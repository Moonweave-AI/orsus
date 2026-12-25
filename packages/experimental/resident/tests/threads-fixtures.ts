/**
 * Host composition for resident thread tests: the production AgentLoop, JSONL
 * Session persistence, preset registry, and default model around the resident
 * plugin over in-memory storage. A restart disposes one Host and boots another
 * over the same storage media and Session root.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Include from '@moonweaveai/cordis-plugin-include'
import Loader from '@moonweaveai/cordis-plugin-loader'
import AgentDefaultModelConfig from '@moonweaveai/orsus-agent-default-model'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import {
  createFakeClock, MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain,
} from '@moonweaveai/orsus-agent-loop-testkit'
import type { FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import AgentPresets from '@moonweaveai/orsus-agent-preset-registry'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { SessionEvent, SessionId } from '@moonweaveai/orsus-session'
import * as JsonlSessionPersistence from '@moonweaveai/orsus-session-persistence-jsonl'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { Config, createResidentPlugin } from '../src/index.ts'
import type { CharterResolver, ResidentDisplayNameResolver, ResidentId, ResidentThreadRecord } from '../src/index.ts'
import { residentDomainSpec } from '../src/schema.ts'
import { residentThreadRecordSchema } from '../src/threads-schema.ts'
import { acceptAllResolver } from './charter-fixtures.ts'

const hosts = new Set<Context>()
const roots: string[] = []

afterEach(async () => {
  for (const ctx of [...hosts].reverse()) await stopHost(ctx)
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

/** Durable state shared by every Host of one test. */
export interface Disk {
  /** Resident storage records. */
  readonly media: MemoryStorageMedia
  /** Root of the JSONL Session store. */
  readonly sessions: string
}

/**
 * Create empty durable state that is removed after the test.
 * @returns the storage media and Session root.
 */
export async function makeDisk(): Promise<Disk> {
  const root = await mkdtemp(join(tmpdir(), 'orsus-resident-threads-'))
  roots.push(root)
  vi.stubEnv('ORSUS_HOME', root)
  return { media: new MemoryStorageMedia(), sessions: join(root, 'sessions') }
}

/**
 * Seed thread rows while no Host holds the resident domain.
 * @param disk - fixture disk whose resident records are kept.
 * @param records - typed rows to add under their Session identities.
 */
export async function seedThreads(disk: Disk, records: readonly ResidentThreadRecord[]): Promise<void> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: disk.media })
  const domain = await ctx.storageDomain.open(residentDomainSpec)
  try {
    for (const record of records) await domain.table('resident_thread').put(record.sessionId, record)
  } finally {
    await domain.close()
    await ctx.fiber.dispose()
  }
}

/** Options of {@link bootHost}. */
export interface HostOptions {
  /** Instant the Host's fake clock starts at. */
  readonly start?: Date
  /** Model responses served in order. */
  readonly script?: ConstructorParameters<typeof MockAdapter>[0]
  /** Resident plugin config. */
  readonly config?: Partial<Config>
  /** Agent presets to register; defaults to `default`. */
  readonly presets?: readonly string[]
  /** Scoped Host lookup for human escalation names. */
  readonly humanDisplayName?: ResidentDisplayNameResolver
  /** Directory answers used by charter validation. */
  readonly charterResolver?: CharterResolver
  /** Optional provider composition before residents are loaded. */
  readonly setup?: (ctx: Context) => Promise<void>
}

/** One booted Host. */
export interface Host {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly adapter: MockAdapter
  readonly warn: ReturnType<typeof vi.fn>
  readonly disk: Disk
  /** Unload only the resident plugin. */
  readonly unloadResident: () => Promise<void>
}

/**
 * Boot a Host over `disk` with the resident plugin on a fake clock.
 * @param disk - durable state from {@link makeDisk}.
 * @param options - clock start, model script, plugin config, and presets.
 * @returns the Host.
 */
export async function bootHost(disk: Disk, options: HostOptions = {}): Promise<Host> {
  const ctx = new Context()
  hosts.add(ctx)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root: disk.sessions, compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(AgentPresets, { default: 'default' })
  for (const id of options.presets ?? ['default']) await ctx.agentPresets.register({ id, plugins: [] })
  await ctx.plugin(AgentDefaultModelConfig, { provider: 'mock', model: 'mock' })
  const adapter = new MockAdapter(options.script ?? [])
  ctx.llm.registerAdapter(['mock'], adapter)
  await mountMemoryStorageDomain(ctx, { media: disk.media })
  const clock = createFakeClock(options.start ?? new Date('2026-11-08T09:00:00.000Z'))
  await options.setup?.(ctx)
  const plugin = createResidentPlugin({ clock, humanDisplayName: options.humanDisplayName })
  const resident = await ctx.plugin(plugin, Config(options.config ?? {}))
  ctx.residents.registerCharterResolver(options.charterResolver ?? acceptAllResolver)
  return { ctx, clock, adapter, warn, disk, unloadResident: () => resident.dispose() }
}

/**
 * Dispose a Host, as a Host shutdown does.
 * @param ctx - context from {@link bootHost}.
 * @returns after every Agent and storage unit is released.
 */
export async function stopHost(ctx: Context): Promise<void> {
  hosts.delete(ctx)
  await ctx.fiber.dispose()
}

/**
 * Send one user prompt and wait until the Agent is idle again.
 * @param ctx - Host context.
 * @param id - Agent id.
 * @param text - prompt text.
 * @returns after the turn ends.
 */
export async function prompt(ctx: Context, id: SessionId, text: string): Promise<void> {
  const agent = ctx.agents.get(id)
  if (agent === undefined) throw new Error(`no live Agent '${id}'`)
  const source = { kind: 'user' as const, ownerEntry: true, rpcId: 'test-owner-prompt' }
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source }))
  await agent.whenIdle()
}

/**
 * Read a resident's stored thread records, ordered by topic key and then Session id.
 * @param host - Host whose storage media to read.
 * @param id - resident whose threads to read.
 * @returns the parsed records.
 */
export function threadsOf(host: Host, id: ResidentId): ResidentThreadRecord[] {
  return Object.values(host.disk.media.records('resident', 'resident_thread'))
    .map(value => residentThreadRecordSchema.parse(value))
    .filter(record => record.residentId === id)
    .sort((a, b) => a.topicKey.localeCompare(b.topicKey) || a.sessionId.localeCompare(b.sessionId))
}

/**
 * Read a stored Session log.
 * @param ctx - Host context.
 * @param id - Session id.
 * @returns the stored events.
 */
export async function storedEvents(ctx: Context, id: SessionId): Promise<readonly SessionEvent[]> {
  const handle = await ctx.sessionPersistence.open(id, 'read')
  try {
    return (await handle.read()).events
  } finally {
    await handle.close()
  }
}
