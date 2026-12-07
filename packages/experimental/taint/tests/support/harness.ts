/** Test host: the production AgentLoop with a scripted model, the real approval service, and the taint plugin. */

import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { onTestFinished } from 'vitest'
import { z } from 'zod'
import { Context } from '@moonweaveai/cordis'
import Include from '@moonweaveai/cordis-plugin-include'
import Loader from '@moonweaveai/cordis-plugin-loader'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, mountMemoryStorageDomain, type AgentLoopTestHarness } from '@moonweaveai/cantilune-agent-loop-testkit'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { pluginRecordOf, SessionId, type Session } from '@moonweaveai/cantilune-session'
import { defineContentToolFixture, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import ApprovalService, { type ApprovalOutcome } from '@moonweaveai/cantilune-user-approval'
import { MockAdapter } from '../../../../core/agent-loop/tests/mock-adapter.ts'
import * as Taint from '../../src/index.ts'

/** One approval question the answerer saw. */
export interface AskedApproval {
  readonly tool: string
  readonly reason: string | undefined
}

/** A booted Host. */
export interface Host {
  readonly ctx: Context
  readonly adapter: MockAdapter
  readonly harness: AgentLoopTestHarness
  /** Working directory of every Agent; a real temporary directory removed when the test ends. */
  readonly cwd: string
  /** Approval questions in the order they were asked. */
  readonly asked: AskedApproval[]
  /** Create an Agent over a fresh Session; `script` gives it its own scripted model, otherwise it shares the Host's. */
  agent(id: string, script?: ConstructorParameters<typeof MockAdapter>[0]): Promise<Agent>
}

/** What a test chooses about the Host. */
export interface HostOptions {
  /** Scripted model responses of Agents without their own script. */
  readonly script?: ConstructorParameters<typeof MockAdapter>[0]
  /** Taint settings; the plugin is not loaded when `taint` is false. */
  readonly config?: Taint.ConfigInput
  /** Taint settings computed from the Host's working directory; used instead of `config` when set. */
  readonly configure?: (cwd: string) => Taint.ConfigInput
  /** Whether to load the taint plugin; default true. */
  readonly taint?: boolean
  /** The answer to every approval question; default `rejected`. */
  readonly outcome?: ApprovalOutcome
  /** YAML text of the `cordis.yml` entry fields after `name`; when set, the Loader loads the plugin instead of `ctx.plugin`. */
  readonly loaderConfigYaml?: string
  /** When false, no working-directory service is mounted and Agents have no working directory; default true. */
  readonly workingDirectory?: boolean
  /** Extra setup before the plugins load. */
  readonly setup?: (ctx: Context, cwd: string) => Promise<void> | void
}

/**
 * Boot a Host and dispose it when the test ends.
 * @param options - script, settings, and approval answer.
 * @returns the Host.
 */
export async function bootHost(options: HostOptions): Promise<Host> {
  const ctx = new Context()
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'dsh-taint-')))
  const agentCwd = options.workingDirectory === false ? {} : { cwd }
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(cwd, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: options.workingDirectory !== false })
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(ApprovalService)
  await options.setup?.(ctx, cwd)
  const asked: AskedApproval[] = []
  ctx.on('approval/request', (req) => {
    asked.push({ tool: req.toolName, reason: req.reason })
    return Promise.resolve(options.outcome ?? 'rejected')
  })
  if (options.loaderConfigYaml !== undefined) {
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.builtins.taint = Taint
    const path = join(cwd, 'cordis.yml')
    await writeFile(path, `- id: taint\n  name: cordis:taint\n${options.loaderConfigYaml}`)
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } })
    await ctx.loader.await()
  } else if (options.taint !== false) {
    await ctx.plugin(Taint, options.configure?.(cwd) ?? options.config ?? {})
  }
  const adapter = new MockAdapter(options.script ?? [])
  ctx.llm.registerAdapter(['mock'], adapter)
  const harness = await mountAgentLoopTestHarness(ctx)
  return {
    ctx, adapter, harness, asked, cwd,
    agent: (id, script) => {
      if (script === undefined) return harness.create(SessionId(id), { provider: 'mock', model: 'mock' }, agentCwd)
      ctx.llm.registerAdapter([`mock-${id}`], new MockAdapter(script))
      return harness.create(SessionId(id), { provider: `mock-${id}`, model: 'mock' }, agentCwd)
    },
  }
}

/**
 * Send one human prompt (an owner-entered user message, which the taint state treats as verified) and wait until idle.
 * @param agent - the Agent to prompt.
 * @param text - prompt text.
 * @returns after the turn ends.
 */
export async function prompt(agent: Agent, text: string): Promise<void> {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', ownerEntry: true, rpcId: 'rpc-1' } }))
  await agent.whenIdle()
}

/** A tool that records its execution and answers with fixed text. */
export function recordingTool(name: string, text: string, executed: string[]): ToolDefinition {
  return defineContentToolFixture({
    name, description: name, parameters: {},
    execute: () => { executed.push(name); return Promise.resolve([{ type: 'text', text }]) },
  })
}

/** Text of every tool result in a Session, in order. */
export function resultTexts(session: Session): string[] {
  return session.snapshotEvents().flatMap(event => event.type === 'tool/result'
    ? [event.data.message.content.map(block => block.type === 'text' ? block.text : '').join('')]
    : [])
}

const observedShape = z.object({ tool: z.string(), trust: z.string(), reason: z.string() })

/** The `plugin:taint/observed` records of a Session as `[tool, trust, reason]`. */
export function observations(session: Session): [string, string, string][] {
  return session.snapshotEvents().flatMap((event) => {
    const record = pluginRecordOf(event)
    if (record?.type !== Taint.TAINT_OBSERVED_TYPE) return []
    const data = observedShape.parse(record.data)
    return [[data.tool, data.trust, data.reason]]
  })
}

/** A tool with one string argument that records its execution and answers with fixed text or a JSON value. */
export function pathTool(name: string, executed: string[], answer: string | (() => string) = `ran:${name}`): ToolDefinition {
  return defineContentToolFixture({
    name, description: name, parameters: { file_path: { type: 'string', required: true } },
    execute: () => { executed.push(name); return Promise.resolve([{ type: 'text', text: typeof answer === 'string' ? answer : answer() }]) },
  })
}

/**
 * The fiber of the taint entry a Host loaded through `loaderConfigYaml`.
 * @param host - a Host booted with `loaderConfigYaml`.
 * @returns the fiber; disposing it unloads the plugin.
 */
export function taintFiber(host: Host) {
  const entry = [...host.ctx.loader.entries()].find(candidate => candidate.options.id === 'taint')
  const fiber = entry?.fiber
  if (fiber === undefined) throw new Error('The taint entry was not loaded through the Loader')
  return fiber
}
