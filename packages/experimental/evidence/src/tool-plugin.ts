/**
 * Registers the evidence tools once `ctx.tools` is mounted and wires their retrieval, comparison,
 * and branch-environment rerun services.
 * @module @moonweaveai/orsus-experimental-evidence/tool-plugin
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-fs'
import { HarnessError } from '@moonweaveai/orsus-llm'
import { renderWebBody } from '@moonweaveai/orsus-tool-web'
import type {} from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-web'
import type {} from '@moonweaveai/orsus-working-directory'
import { CallSeqs } from './call-seqs.ts'
import { EvidenceActorId } from './ids.ts'
import { createEnvironmentRerunner } from './rerunner.ts'
import { createEvidenceTools, type EvidenceToolLimits } from './tools.ts'
import type { EvidenceActor, EvidenceService } from './types.ts'
import type { ExcerptComparator, RunRerunner, VerifyReaders } from './verify-routine.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Re-executes recorded experiment runs in a branch environment for `evidence_verify`; falls back to `ctx.environments` when absent. */
    evidenceRerunner: RunRerunner
    /** Optional semantic comparator judging whether a verified excerpt supports or contradicts a claim. */
    evidenceComparator: ExcerptComparator
  }
}

/** Retrieval and rerun bounds of one verification. */
export interface EvidenceRetrievalLimits {
  /** Largest file or rerun metrics artifact `evidence_verify` reads, in bytes. */
  readonly maxVerifyBytes: number
  /** Most source characters `evidence_verify` converts from one fetched page. */
  readonly maxVerifyChars: number
  /** OCI image repository paired with `run.imageDigest` when no existing environment carries that digest. */
  readonly rerunImageRepository: string
  /** Workspace-relative or environment path of the metrics artifact hashed after a branch-environment rerun. */
  readonly rerunMetricsPath: string
  /** Milliseconds the environment helper waits between terminating a rerun process and killing it. */
  readonly rerunGraceMs: number
  /** Maximum stdout/stderr bytes retained per stream during a branch-environment rerun. */
  readonly rerunOutputMaxBytes: number
}

/**
 * Resolve the evidence actor of a calling Agent: its owning resident when `ctx.residentMemory` links one, otherwise
 * its Session.
 * @param ctx - Cordis context for the optional `residentMemory` lookup.
 * @returns async actor resolver.
 */
export function evidenceActorResolver(ctx: Context): (agent: Agent) => Promise<EvidenceActor> {
  return async (agent) => {
    const resident = await ctx.get('residentMemory')?.residentOf(agent.session.id)
    return resident === undefined
      ? { kind: 'session', id: EvidenceActorId(agent.session.id) }
      : { kind: 'resident', id: EvidenceActorId(resident) }
  }
}

function readersOfAgent(ctx: Context, limits: EvidenceRetrievalLimits): (agent: Agent) => VerifyReaders {
  return (agent) => {
    const web = ctx.get('web')
    const fs = agent.ctx.get('fs')
    const workingDirectory = agent.ctx.get('workingDirectory')
    const environments = ctx.get('environments')
    const rerunner = ctx.get('evidenceRerunner')
      ?? (environments === undefined ? undefined : createEnvironmentRerunner(environments, {
        imageRepository: limits.rerunImageRepository,
        metricsPath: limits.rerunMetricsPath,
        graceMs: limits.rerunGraceMs,
        outputMaxBytes: limits.rerunOutputMaxBytes,
        maxMetricsBytes: limits.maxVerifyBytes,
      }))
    const compareExcerpt = ctx.get('evidenceComparator')
    return {
      ...web === undefined ? {} : {
        fetchPage: async (url: string, signal: AbortSignal) => {
          const result = await web.fetch({ url }, signal)
          if (result.statusCode < 200 || result.statusCode >= 300) throw new HarnessError(`HTTP status ${result.statusCode}`, `HTTP_${result.statusCode}`)
          const rendered = renderWebBody(result.body, limits.maxVerifyChars)
          return { text: rendered.text, truncated: result.truncated || rendered.sourceTruncated }
        },
      },
      ...fs === undefined ? {} : {
        readFile: async (locator: string, signal: AbortSignal) => {
          const cwd = workingDirectory === undefined ? undefined : await workingDirectory.ensure(agent, signal)
          const target = await fs.resolve(locator, cwd === undefined ? {} : { cwd })
          return fs.readBytes(target, signal, limits.maxVerifyBytes)
        },
      },
      rerunner,
      compareExcerpt,
    }
  }
}

/**
 * Register the four evidence tools when `ctx.tools` is mounted.
 * @param ctx - plugin context; the registrations unwind with it.
 * @param evidence - the mounted ledger.
 * @param limits - validated tool, retrieval, and rerun bounds.
 */
export function mountEvidenceTools(ctx: Context, evidence: EvidenceService, limits: EvidenceToolLimits & EvidenceRetrievalLimits): void {
  const plugin = '@moonweaveai/orsus-experimental-evidence'
  const calls = new CallSeqs()
  void ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.on('session/event', (session, event) => { calls.observe(session, event) }), 'evidence.call-seqs')
    const tools = createEvidenceTools({
      evidence,
      limits,
      calls,
      actorOf: evidenceActorResolver(scope),
      readersOf: readersOfAgent(scope, limits),
    })
    for (const tool of tools) {
      scope.tools.register(tool)
      scope.tools.attestEffect(tool, { plugin, effect: tool.name === 'evidence_query' ? 'read' : 'write' })
    }
  })
}
