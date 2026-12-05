/**
 * Registers the evidence tools once `ctx.tools` is mounted and wires their retrieval services.
 * @module @moonweaveai/dsh-experimental-evidence/tool-plugin
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-fs'
import { HarnessError } from '@moonweaveai/dsh-llm'
import { renderWebBody } from '@moonweaveai/dsh-tool-web'
import type {} from '@moonweaveai/dsh-tools'
import type {} from '@moonweaveai/dsh-web'
import type {} from '@moonweaveai/dsh-working-directory'
import { CallSeqs } from './call-seqs.ts'
import { EvidenceActorId } from './ids.ts'
import { createEvidenceTools, type EvidenceToolLimits } from './tools.ts'
import type { EvidenceActor, EvidenceService } from './types.ts'
import type { RunRerunner, VerifyReaders } from './verify-routine.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Re-executes recorded experiment runs in a branch environment for `evidence_verify`; absent until a provider mounts it. */
    evidenceRerunner: RunRerunner
  }
}

/** Retrieval bounds of one verification. */
export interface EvidenceRetrievalLimits {
  /** Largest file `evidence_verify` reads, in bytes. */
  readonly maxVerifyBytes: number
  /** Most source characters `evidence_verify` converts from one fetched page. */
  readonly maxVerifyChars: number
}

function actorOfAgent(ctx: Context): (agent: Agent) => Promise<EvidenceActor> {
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
    return {
      ...web === undefined ? {} : {
        fetchPage: async (url: string, signal: AbortSignal) => {
          const result = await web.fetch({ url }, signal)
          if (result.statusCode < 200 || result.statusCode >= 300) throw new HarnessError(`HTTP status ${result.statusCode}`, `HTTP_${result.statusCode}`)
          return renderWebBody(result.body, limits.maxVerifyChars).text
        },
      },
      ...fs === undefined ? {} : {
        readFile: async (locator: string, signal: AbortSignal) => {
          const cwd = workingDirectory === undefined ? undefined : await workingDirectory.ensure(agent, signal)
          const target = await fs.resolve(locator, cwd === undefined ? {} : { cwd })
          return fs.readBytes(target, signal, limits.maxVerifyBytes)
        },
      },
      rerunner: ctx.get('evidenceRerunner'),
    }
  }
}

/**
 * Register the four evidence tools when `ctx.tools` is mounted.
 * @param ctx - plugin context; the registrations unwind with it.
 * @param evidence - the mounted ledger.
 * @param limits - validated tool and retrieval bounds.
 */
export function mountEvidenceTools(ctx: Context, evidence: EvidenceService, limits: EvidenceToolLimits & EvidenceRetrievalLimits): void {
  const plugin = '@moonweaveai/dsh-experimental-evidence'
  const calls = new CallSeqs()
  void ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.on('session/event', (session, event) => { calls.observe(session, event) }), 'evidence.call-seqs')
    const tools = createEvidenceTools({ evidence, limits, calls, actorOf: actorOfAgent(scope), readersOf: readersOfAgent(scope, limits) })
    for (const tool of tools) {
      scope.tools.register(tool)
      scope.tools.attestEffect(tool, { plugin, effect: tool.name === 'evidence_query' ? 'read' : 'write' })
    }
  })
}
