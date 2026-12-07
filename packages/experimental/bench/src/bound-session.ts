/**
 * Production task runner: runs the task's Agent on the Host with its Session bound to the task environment through
 * the environment binding, so every file, process, and shell tool of the Agent runs in the environment. It then
 * reads usage from the recorded Session and copies the Session log and declared files out before the environment
 * is destroyed.
 * @module @moonweaveai/cantilune-experimental-bench/bound-session
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { installModelSelection, type Agent, type ModelSelectionRef } from '@moonweaveai/cantilune-agent'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { SESSION_FORMAT_VERSION, type SessionEvent, type SessionHeader, type SessionId } from '@moonweaveai/cantilune-session'
import { sessionFormatLogFilename } from '@moonweaveai/cantilune-session-format'
import type {} from '@moonweaveai/cantilune-agent-preset-registry'
import type {} from '@moonweaveai/cantilune-session-query'
import type {} from '@moonweaveai/cantilune-subagent'
import type {} from '@moonweaveai/cantilune-fs'
import type {} from '@moonweaveai/cantilune-experimental-environment'
import { readEnvironmentFile, resolveDeclared, type ArtifactStore } from './artifacts.ts'
import { BenchError } from './errors.ts'
import { runSetup } from './setup.ts'
import type { BenchArtifact, BenchSuite, TaskContext, TaskRunner, TaskRunRequest, TaskTranscript, TaskUsage } from './types.ts'

/** Settings and hooks of {@link createBoundSessionRunner}. */
export interface BoundSessionRunnerOptions {
  /** Where Session logs and declared files are kept. */
  readonly artifacts: ArtifactStore
  /** Agent preset of the Host's `agentPresets` registry the task Agent mounts; absent uses the registry default. */
  readonly agentPreset: string | undefined
  /** Milliseconds the setup script may take. */
  readonly stepTimeoutMs: number
  /** Largest declared file kept, in bytes. */
  readonly artifactMaxBytes: number
  /** Mints the Session id of a task; defaults to a random `bench-` id. */
  readonly newSessionId?: (() => SessionId) | undefined
}

/** Host services the runner uses, resolved when a run starts. */
interface HostServices {
  readonly agents: Context['agents']
  readonly bindings: Context['environmentBindings']
  readonly query: Context['sessionQuery']
  readonly sessions: Context['sessions']
  readonly fs: Context['fs']
  readonly presets: Context['agentPresets']
}

type NeededService = 'agents' | 'environmentBindings' | 'sessionQuery' | 'sessions' | 'fs' | 'agentPresets'

function need<K extends NeededService>(ctx: Context, name: K): NonNullable<Context[K]> {
  const service = ctx.get(name)
  if (service === undefined) throw new BenchError(`The Host does not mount ${name}, which the task runner needs.`, 'BENCH_RUNNER_UNAVAILABLE')
  return service
}

function services(ctx: Context): HostServices {
  return {
    agents: need(ctx, 'agents'),
    bindings: need(ctx, 'environmentBindings'),
    query: need(ctx, 'sessionQuery'),
    sessions: need(ctx, 'sessions'),
    fs: need(ctx, 'fs'),
    presets: need(ctx, 'agentPresets'),
  }
}

/**
 * Split a preset model into the provider route and the provider's model id.
 * @param model - `<provider>/<model>`.
 * @returns the pair.
 * @throws BenchError `BENCH_MODEL_INVALID` when either part is empty.
 */
function parseModel(model: string): { provider: string; model: string } {
  const slash = model.indexOf('/')
  if (slash < 1 || slash === model.length - 1) {
    throw new BenchError('The preset model must be written <provider>/<model>.', 'BENCH_MODEL_INVALID')
  }
  return { provider: model.slice(0, slash), model: model.slice(slash + 1) }
}

/** Outcome of the task's turns, read from the recorded Session. */
interface RunFacts {
  readonly answer: string
  readonly reason: string
  readonly usage: TaskUsage
}

const NO_TURN: RunFacts = { answer: '', reason: 'no turn', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 } }

function foldEvents(events: readonly SessionEvent[]): RunFacts {
  let started = false
  let answer = ''
  let reason = 'none'
  let inputTokens = 0
  let outputTokens = 0
  let costUsd = 0
  for (const event of events) {
    if (event.type === 'turn/start') started = true
    if (!started) continue
    if (event.type === 'assistant/message') {
      const joined = event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('')
      if (joined !== '') answer = joined
      const { usage } = event.data
      if (usage !== undefined) {
        inputTokens += usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
        outputTokens += usage.outputTokens
        costUsd += usage.costUsd ?? 0
      }
    }
    if (event.type === 'turn/end') {
      const { reason: ended } = event.data
      // Reasons other plugins merge into the map are recorded by their kind.
      reason = ended.kind === 'error' ? ended.error.code : ended.kind
    }
  }
  return { answer, reason, usage: { inputTokens, outputTokens, costUsd } }
}

/** Canonical JSONL text of a Session log: the header line, then one line per event. */
function serialize(header: SessionHeader, events: readonly SessionEvent[]): string {
  const head = JSON.stringify({ type: 'session', delegationDepth: 0, ...header })
  return `${[head, ...events.map(event => JSON.stringify(event))].join('\n')}\n`
}

/** Owner of the task environment record, which the binding looks up to lease the same environment. */
type EnvironmentOwner = TaskContext['environment']['owner']

async function bind(host: HostServices, agent: Agent, context: TaskContext): Promise<void> {
  const owner: EnvironmentOwner = context.environment.owner
  await host.bindings.rebind(agent, { mode: 'own' }, { source: 'command', owner }, 'command')
  if (host.bindings.current(agent)?.data.environmentId !== context.environment.id) {
    throw new BenchError('The task Agent did not bind to the task environment.', 'BENCH_AGENT_FAILED')
  }
}

/** Submit the task and wait until the Agent and its subagents are idle; cancel the Agent when the task aborts. */
async function drive(ctx: Context, agent: Agent, prompt: string, signal: AbortSignal): Promise<void> {
  const cancel = (): void => { agent.cancel({ kind: 'user' }) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
    const subagents = ctx.get('subagents')
    /* jscpd:ignore-start */ // The idle loop of the headless profile; sharing needs an export from that bundle.
    while (true) {
      await agent.whenIdle()
      const idleSeq = agent.session.seq
      if (!await subagents?.waitForChildren(agent) && agent.status === 'idle' && agent.session.seq === idleSeq) break
    }
    /* jscpd:ignore-end */
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

async function declared(
  request: TaskRunRequest, store: ArtifactStore, maxBytes: number,
): Promise<BenchArtifact[]> {
  const { context } = request
  const kept: BenchArtifact[] = []
  for (const [index, path] of request.artifacts.entries()) {
    const absolute = resolveDeclared(context.workspacePath, path)
    const bytes = await readEnvironmentFile(context.lease, absolute, maxBytes, context.signal)
    if (bytes === undefined) continue
    kept.push(await store.keep(context.runId, context.task.id, `file:${path}`, `file-${index}`, bytes))
  }
  return kept
}

/**
 * Build the production task runner over the Host's Agent registry.
 * @param ctx - Host context; its Agent, environment binding, Session, and Session query services are read when a run starts.
 * @param options - artifact store, preset, limits, and Session id minter.
 * @returns the runner; register it with `ctx.bench.registerRunner` or use it as the plugin default.
 */
export function createBoundSessionRunner(ctx: Context, options: BoundSessionRunnerOptions): TaskRunner {
  const newSessionId = options.newSessionId ?? ((): SessionId => brandString<SessionId>(`bench-${randomUUID()}`))
  return {
    check(suite: BenchSuite): void {
      services(ctx)
      if (suite.preset.patches.length > 0) {
        throw new BenchError(
          `Suite ${suite.id} lists overlay patches; a Host Session takes its composition from the Host's agent preset, so patches are not applied.`,
          'BENCH_RUNNER_UNAVAILABLE',
        )
      }
      parseModel(suite.preset.model)
    },
    async run(request: TaskRunRequest): Promise<TaskTranscript> {
      const { context } = request
      const { task, preset, runId } = context
      await runSetup(request, options.stepTimeoutMs)
      const host = services(ctx)
      const selection = parseModel(preset.model)
      const sessionId = newSessionId()
      const { fs, presets } = host
      const cwd = fs.processPath(await fs.resolve('.'))
      const handle = await host.agents.create({
        sessionId,
        signal: context.signal,
        meta: { cwd },
        agentOptions: selection,
        setup: async (agentCtx: Context) => {
          await presets.mount(agentCtx, options.agentPreset)
          const selected: ModelSelectionRef = { current: selection, assembled: undefined }
          installModelSelection(agentCtx, selected)
        },
      })
      const { agent } = handle
      const failures: unknown[] = []
      let facts: RunFacts = NO_TURN
      let kept: BenchArtifact[] = []
      try {
        await bind(host, agent, context)
        await drive(ctx, agent, task.prompt, context.signal)
        await host.sessions.flush(agent.session)
        const log = await host.query.readSession(sessionId)
        facts = foldEvents(log.events)
        const session = await options.artifacts.keep(
          runId, task.id, 'session', sessionFormatLogFilename(SESSION_FORMAT_VERSION), serialize(log.session, log.events),
        )
        kept = [session, ...await declared(request, options.artifacts, options.artifactMaxBytes)]
      } catch (error: unknown) {
        failures.push(error)
      } finally {
        try {
          await host.bindings.rebind(agent, undefined, { source: 'command' }, 'released')
        } catch (error: unknown) {
          failures.push(error)
        }
        try {
          await handle.dispose()
        } catch (error: unknown) {
          failures.push(error)
        }
      }
      if (failures.length > 0) throw failures[0]
      if (facts.reason !== 'completed') {
        throw new BenchError(`The agent run of task ${task.id} ended without completing (${facts.reason}).`, 'BENCH_AGENT_FAILED')
      }
      return { sessionId, answer: facts.answer, usage: facts.usage, artifacts: kept }
    },
  }
}
