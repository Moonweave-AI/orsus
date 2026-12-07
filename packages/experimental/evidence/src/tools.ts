/**
 * Model tools `evidence_add`, `evidence_link`, `evidence_verify`, and `evidence_query` over `ctx.evidence`.
 * @module @moonweaveai/cantilune-experimental-evidence/tools
 */

import type { Agent } from '@moonweaveai/cantilune-agent'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/cantilune-tools'
import type { CallSeqs } from './call-seqs.ts'
import { EvidenceError } from './errors.ts'
import { linkedSources } from './links.ts'
import {
  ClaimId,
  ContentHash,
  RunId,
  SourceId,
  claimIdOf,
  hashContent,
  isContentHash,
  type LinkRelation,
  type SourceKind,
} from './ids.ts'
import {
  presentAddCall,
  presentAddResult,
  presentLinkCall,
  presentLinkResult,
  presentQueryCall,
  presentQueryResult,
  presentVerifyCall,
  presentVerifyResult,
} from './presentation.ts'
import {
  ADD_OUTPUT,
  ADD_PARAMETERS,
  LINK_OUTPUT,
  LINK_PARAMETERS,
  QUERY_OUTPUT,
  QUERY_PARAMETERS,
  VERIFY_OUTPUT,
  VERIFY_PARAMETERS,
} from './tool-schemas.ts'
import type { ClaimRecord, ClaimSourceRecord, EvidenceActor, EvidenceRunRecord, EvidenceService, RunInput, SourceRecord } from './types.ts'
import { verifyClaim, type VerifyReaders } from './verify-routine.ts'

/** Validated bounds on tool arguments and results. */
export interface EvidenceToolLimits {
  /** Claims `evidence_query` lists when the call omits `limit`. */
  readonly defaultQueryLimit: number
  /** Most claims one `evidence_query` may list. */
  readonly maxQueryLimit: number
  /** Characters of claim text shown per claim in a list. */
  readonly queryTextChars: number
  /** Most sources one `evidence_add` may cite and one `evidence_verify` may check. */
  readonly maxSources: number
  /** Cooperative time budget of one `evidence_verify`, in milliseconds. */
  readonly verifyTimeoutMs: number
}

/** What the tools consume. */
export interface EvidenceToolDeps {
  /** The ledger. */
  readonly evidence: EvidenceService
  /** Bounds on arguments and results. */
  readonly limits: EvidenceToolLimits
  /** Positions of in-flight calls in their Session logs. */
  readonly calls: CallSeqs
  /**
   * Resolve the principal a call acts as.
   * @param agent - the calling Agent.
   * @returns the owning resident when the Session belongs to one, otherwise the Session.
   */
  readonly actorOf: (agent: Agent) => Promise<EvidenceActor>
  /**
   * Build the retrieval functions of one verification from the services mounted for the caller.
   * @param agent - the calling Agent.
   * @returns readers for the mounted services; an absent service leaves its reader out.
   */
  readonly readersOf: (agent: Agent) => VerifyReaders
}

/** One run tuple as the model writes it. */
interface RunArg {
  readonly commit?: string
  readonly patchHash?: string
  readonly imageDigest?: string
  readonly lockfileHash?: string
  readonly seed?: string
  readonly command?: string
  readonly datasetHash?: string
  readonly metricsHash?: string
  readonly startedAt?: number
  readonly endedAt?: number
}

/** One source as the model writes it. */
interface SourceArg {
  readonly kind: SourceKind
  readonly locator?: string
  readonly relation?: LinkRelation
  readonly excerpt?: string
  readonly page?: number
  readonly section?: string
  readonly figure?: string
  readonly contentHash?: string
  readonly run?: RunArg
}

function invalid(message: string): EvidenceError {
  return new EvidenceError(message, 'EVIDENCE_INPUT_INVALID')
}

function agentOf(exec: ToolRunContext): Agent {
  if (exec.agent === undefined) throw new EvidenceError('Evidence tools need a calling Agent.', 'EVIDENCE_TOOL_NO_AGENT')
  return exec.agent
}

function clip(text: string, chars: number): string {
  return text.length <= chars ? text : `${text.slice(0, Math.max(0, chars - 1))}…`
}

function hashArg(field: string, value: string): ContentHash {
  if (!isContentHash(value)) throw invalid(`${field} must be 64 lowercase hexadecimal digits`)
  return ContentHash(value)
}

function runInputOf(run: RunArg): RunInput {
  return {
    ...run.commit === undefined ? {} : { commit: run.commit },
    ...run.patchHash === undefined ? {} : { patchHash: hashArg('run.patchHash', run.patchHash) },
    ...run.imageDigest === undefined ? {} : { imageDigest: run.imageDigest },
    ...run.lockfileHash === undefined ? {} : { lockfileHash: hashArg('run.lockfileHash', run.lockfileHash) },
    ...run.seed === undefined ? {} : { seed: run.seed },
    ...run.command === undefined ? {} : { command: run.command },
    ...run.datasetHash === undefined ? {} : { datasetHash: hashArg('run.datasetHash', run.datasetHash) },
    ...run.metricsHash === undefined ? {} : { metricsHash: hashArg('run.metricsHash', run.metricsHash) },
    ...run.startedAt === undefined ? {} : { startedAt: run.startedAt },
    ...run.endedAt === undefined ? {} : { endedAt: run.endedAt },
  }
}

/** Create or extend the run an experiment-run source names, and return it. */
async function runOf(evidence: EvidenceService, arg: SourceArg): Promise<EvidenceRunRecord> {
  if (arg.run !== undefined) {
    const input = runInputOf(arg.run)
    return arg.locator === undefined ? evidence.recordRun(input) : evidence.updateRun(RunId(arg.locator), input)
  }
  if (arg.locator === undefined) throw invalid('an experiment-run source needs a locator or a run')
  const run = evidence.getRun(RunId(arg.locator))
  if (run === undefined) throw new EvidenceError('an experiment-run source must name a recorded run', 'EVIDENCE_RUN_NOT_FOUND', { runId: RunId(arg.locator) })
  return run
}

/** Record the source one argument describes; an experiment-run source also records or extends its run. */
async function recordSource(evidence: EvidenceService, arg: SourceArg): Promise<SourceRecord> {
  const fields = {
    ...arg.excerpt === undefined ? {} : { excerpt: arg.excerpt },
    ...arg.page === undefined ? {} : { page: arg.page },
    ...arg.section === undefined ? {} : { section: arg.section },
    ...arg.figure === undefined ? {} : { figure: arg.figure },
  }
  if (arg.kind === 'experiment-run') {
    const run = await runOf(evidence, arg)
    const contentHash = arg.contentHash === undefined ? run.metricsHash ?? hashContent(run.id) : hashArg('contentHash', arg.contentHash)
    return evidence.addSource({ kind: arg.kind, locator: run.id, contentHash, ...fields })
  }
  if (arg.locator === undefined) throw invalid(`a ${arg.kind} source needs a locator`)
  const contentHash = arg.contentHash !== undefined
    ? hashArg('contentHash', arg.contentHash)
    : arg.excerpt !== undefined ? hashContent(arg.excerpt) : undefined
  if (contentHash === undefined) throw invalid('a source needs an excerpt or a contentHash')
  return evidence.addSource({ kind: arg.kind, locator: arg.locator, contentHash, ...fields })
}

function actorView(actor: EvidenceActor): { kind: EvidenceActor['kind']; id: string } {
  return { kind: actor.kind, id: actor.id }
}

function sourceView(source: SourceRecord, link: ClaimSourceRecord) {
  return {
    id: source.id,
    kind: source.kind,
    locator: source.locator,
    relation: link.relation,
    ...source.excerpt === undefined ? {} : { excerpt: source.excerpt },
    ...source.page === undefined ? {} : { page: source.page },
    ...source.section === undefined ? {} : { section: source.section },
    ...source.figure === undefined ? {} : { figure: source.figure },
    linkedBy: actorView(link.linkedBy),
  }
}

function claimSummary(claim: ClaimRecord, textChars: number) {
  return {
    id: claim.id,
    kind: claim.kind,
    status: claim.status,
    confidence: claim.confidence,
    ...claim.verifier === undefined ? {} : { verifier: claim.verifier },
    text: clip(claim.text, textChars),
  }
}

function runView(run: EvidenceRunRecord) {
  return {
    id: run.id,
    ...run.commit === undefined ? {} : { commit: run.commit },
    ...run.patchHash === undefined ? {} : { patchHash: run.patchHash },
    ...run.imageDigest === undefined ? {} : { imageDigest: run.imageDigest },
    ...run.lockfileHash === undefined ? {} : { lockfileHash: run.lockfileHash },
    ...run.seed === undefined ? {} : { seed: run.seed },
    ...run.command === undefined ? {} : { command: run.command },
    ...run.datasetHash === undefined ? {} : { datasetHash: run.datasetHash },
    ...run.metricsHash === undefined ? {} : { metricsHash: run.metricsHash },
    ...run.startedAt === undefined ? {} : { startedAt: run.startedAt },
    ...run.endedAt === undefined ? {} : { endedAt: run.endedAt },
  }
}

/** Tell the model which run a refused result claim left recorded, so the next call can fill it in. */
function withRunHint(error: unknown): unknown {
  if (!(error instanceof EvidenceError) || error.code !== 'EVIDENCE_RUN_TUPLE_INCOMPLETE' || error.runId === undefined) return error
  return new EvidenceError(
    `${error.message}. Run ${error.runId} is recorded: call evidence_add again with sources[].locator set to ${error.runId} and run holding the missing fields.`,
    error.code,
    { runId: error.runId, claimId: error.claimId, sourceId: error.sourceId, missingFields: error.missingFields, cause: error },
  )
}

function requireClaim(evidence: EvidenceService, id: string): ClaimRecord {
  const claimId = ClaimId(id)
  const claim = evidence.getClaim(claimId)
  if (claim === undefined) throw new EvidenceError('claim does not exist', 'EVIDENCE_CLAIM_NOT_FOUND', { claimId })
  return claim
}

function json(value: unknown) {
  return [{ type: 'text' as const, text: JSON.stringify(value) }]
}

/**
 * Build the four evidence tools.
 * @param deps - ledger, limits, call positions, actor resolution, and retrieval services.
 * @returns `evidence_add`, `evidence_link`, `evidence_verify`, and `evidence_query`, in registration order.
 */
export function createEvidenceTools(deps: EvidenceToolDeps): [ToolDefinition, ToolDefinition, ToolDefinition, ToolDefinition] {
  const { evidence, limits } = deps

  const add = defineTool({
    name: 'evidence_add',
    description: 'Record a claim in the evidence ledger with the sources that support or contradict it, so a reader can trace it. Copy the passage you rely on into excerpt verbatim; evidence_verify later re-checks it. A result claim (a measured outcome) needs a supporting experiment-run source whose run holds commit, imageDigest, lockfileHash, seed, command, datasetHash, metricsHash, startedAt, and endedAt. Recording the same kind and text again adds only the new sources.',
    parameters: ADD_PARAMETERS,
    output: {
      schema: ADD_OUTPUT,
      render: (_args, value) => json(value),
      presentationMeta: (_args, value) => ({ sources: value.sources.length, alreadyRecorded: value.alreadyRecorded }),
    },
    async execute(args, exec) {
      const agent = agentOf(exec)
      const cited = args.sources ?? []
      if (cited.length > limits.maxSources) throw invalid(`cite at most ${limits.maxSources} sources per call`)
      const claimId = claimIdOf(args.kind, args.text.trim())
      const alreadyRecorded = evidence.getClaim(claimId) !== undefined
      const actor = await deps.actorOf(agent)
      const seq = deps.calls.seqOf(agent.session, exec)
      exec.signal.throwIfAborted()
      const recorded: { source: SourceRecord; relation: LinkRelation }[] = []
      for (const arg of cited) {
        recorded.push({ source: await recordSource(evidence, arg), relation: arg.relation ?? 'supports' })
      }
      let claim: ClaimRecord
      try {
        claim = await evidence.addClaim({
          text: args.text,
          kind: args.kind,
          confidence: args.confidence,
          createdBy: actor,
          session: agent.session.id,
          seq,
          sources: recorded.map(({ source, relation }) => ({ sourceId: source.id, relation })),
        })
      } catch (error) {
        throw withRunHint(error)
      }
      return {
        claimId: claim.id,
        kind: claim.kind,
        status: claim.status,
        alreadyRecorded,
        sources: linkedSources(evidence, claim.id)
          .filter(({ source, link: stored }) => recorded.some(item => item.source.id === source.id && item.relation === stored.relation))
          .map(({ source, link: stored }) => sourceView(source, stored)),
      }
    },
    presentCall: presentAddCall,
    presentResult: presentAddResult,
  })

  const link = defineTool({
    name: 'evidence_link',
    description: 'Link a source to a recorded claim as support or as a contradiction. Give the id of a stored source, or describe a new source. A contradicting source whose excerpt is still present makes evidence_verify mark the claim contradicted.',
    parameters: LINK_PARAMETERS,
    output: {
      schema: LINK_OUTPUT,
      render: (_args, value) => json(value),
      presentationMeta: (_args, value) => ({ relation: value.relation }),
    },
    async execute(args, exec) {
      const agent = agentOf(exec)
      const { sourceId: givenId, source } = args
      if ((givenId === undefined) === (source === undefined)) throw invalid('give exactly one of sourceId and source')
      const actor = await deps.actorOf(agent)
      exec.signal.throwIfAborted()
      const sourceId = givenId === undefined ? (await recordSource(evidence, source as SourceArg)).id : SourceId(givenId)
      const stored = await evidence.linkSource({ claimId: ClaimId(args.claimId), sourceId, relation: args.relation ?? 'supports', actor })
      return { claimId: stored.claimId, sourceId: stored.sourceId, relation: stored.relation, linkedBy: actorView(stored.linkedBy) }
    },
    presentCall: presentLinkCall,
    presentResult: presentLinkResult,
  })

  const verify = defineTool({
    name: 'evidence_verify',
    description: 'Check a recorded claim against its sources and record the verdict with the verifier and time. URL and file sources are fetched again and must still contain the stored excerpt; an experiment-run source is rerun in a branch environment and must reproduce the stored metrics hash. A confirmed contradicting source or a failed rerun marks the claim contradicted; a lost excerpt marks it unverified. Nothing is deleted. With retract, withdraw a claim you now know is wrong: it stays recorded with status retracted. Fails when a service the sources need is not mounted.',
    parameters: VERIFY_PARAMETERS,
    timeoutMs: limits.verifyTimeoutMs,
    output: {
      schema: VERIFY_OUTPUT,
      render: (_args, value) => json(value),
      presentationMeta: (_args, value) => ({ status: value.status, recorded: value.recorded }),
    },
    async execute(args, exec) {
      const agent = agentOf(exec)
      const actor = await deps.actorOf(agent)
      if (args.retract === true) {
        if (args.sourceIds !== undefined) throw invalid('sourceIds cannot be used with retract')
        const reason = args.reason?.trim()
        if (reason === undefined || reason === '') throw invalid('retract needs a reason')
        const claim = requireClaim(evidence, args.claimId)
        const recorded = claim.status !== 'retracted'
        const updated = recorded ? await evidence.setStatus(claim.id, 'retracted', { actor, note: reason }) : claim
        return { claimId: claim.id, action: 'retract' as const, previousStatus: claim.status, status: updated.status, recorded, checks: [] }
      }
      const report = await verifyClaim(evidence, deps.readersOf(agent), {
        claimId: ClaimId(args.claimId),
        actor,
        maxSources: limits.maxSources,
        signal: exec.signal,
        ...(args.sourceIds === undefined ? {} : { sourceIds: args.sourceIds.map(id => SourceId(id)) }),
      })
      return {
        claimId: report.claimId,
        action: 'verify' as const,
        previousStatus: report.previousStatus,
        status: report.status,
        recorded: report.recorded,
        checks: report.checks.map(check => ({ ...check })),
      }
    },
    presentCall: presentVerifyCall,
    presentResult: presentVerifyResult,
  })

  const query = defineTool({
    name: 'evidence_query',
    description: 'List claims in the evidence ledger, filtered by text, kind, status, or this Session, or read one claim by id with its sources (locator, excerpt, page, section, figure, who linked them), its runs, and its status history with each verifier.',
    parameters: QUERY_PARAMETERS,
    output: {
      schema: QUERY_OUTPUT,
      render: (_args, value) => json(value),
      presentationMeta: (_args, value) => ({ total: value.total }),
    },
    isConcurrencySafe: () => true,
    // oxlint-disable-next-line typescript/require-await -- The tool interface is asynchronous; this query only reads the ledger.
    async execute(args, exec) {
      if (args.limit !== undefined && (args.limit < 1 || args.limit > limits.maxQueryLimit)) {
        throw invalid(`limit must be from 1 to ${limits.maxQueryLimit}`)
      }
      if (args.claimId !== undefined) {
        const claim = requireClaim(evidence, args.claimId)
        const sources = linkedSources(evidence, claim.id)
        const runs = sources.flatMap(({ source }) => {
          const run = source.kind === 'experiment-run' ? evidence.getRun(RunId(source.locator)) : undefined
          return run === undefined ? [] : [runView(run)]
        })
        return {
          total: 1,
          claims: [claimSummary(claim, limits.queryTextChars)],
          detail: {
            claim: claimSummary(claim, claim.text.length),
            createdBy: actorView(claim.createdBy),
            sources: sources.map(({ source, link: stored }) => sourceView(source, stored)),
            runs,
            history: evidence.statusHistory(claim.id).map(change => ({
              index: change.index,
              status: change.status,
              ...change.previousStatus === undefined ? {} : { previousStatus: change.previousStatus },
              ...change.verifier === undefined ? {} : { verifier: change.verifier },
              by: actorView(change.changedBy),
              ...change.note === undefined ? {} : { note: change.note },
            })),
          },
        }
      }
      const needle = args.text?.toLowerCase()
      const matches = evidence.listClaims({
        ...args.kind === undefined ? {} : { kind: args.kind },
        ...args.status === undefined ? {} : { status: args.status },
        ...args.mine === true ? { session: agentOf(exec).session.id } : {},
      }).filter(claim => needle === undefined || claim.text.toLowerCase().includes(needle))
      return {
        total: matches.length,
        claims: matches.slice(0, args.limit ?? limits.defaultQueryLimit).map(claim => claimSummary(claim, limits.queryTextChars)),
      }
    },
    presentCall: presentQueryCall,
    presentResult: presentQueryResult,
  })

  return [add, link, verify, query]
}
