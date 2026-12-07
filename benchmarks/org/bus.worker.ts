/**
 * Isolated worker: drives the production agent bus with its default limits through three phases. Fan-out sends
 * 2,000 envelopes over 100 four-resident threads. The limit phase sends 100 envelopes from one resident to
 * another against the 30-per-hour pair limit. The hop phase runs 50 reply chains that deliver seven envelopes and
 * escalate the eighth at the hop limit; replies are attributed through the same `observe` entry the plugin
 * registers on `session/event`.
 */

import { performance } from 'node:perf_hooks'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { Agent } from '@moonweaveai/cantilune-agent'
import {
  BusError, Config as BusConfig, createAgentBusPlugin,
  type AgentBusService, type BusDirectory, type MemberRef, type ThreadId,
} from '@moonweaveai/cantilune-experimental-agent-bus'
import type { HumanInboxService, InboxItemId } from '@moonweaveai/cantilune-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import type { UserMessage } from '@moonweaveai/cantilune-llm'
import type { SessionEvent } from '@moonweaveai/cantilune-session'
import { SessionId } from '@moonweaveai/cantilune-session'
import { stub } from './stub.ts'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { summarizeLatencies, tenths, type LatencySummary } from './stats.ts'
import {
  BUS_CHAIN_COUNT, BUS_CHAIN_LENGTH, BUS_FANOUT_SENDS, BUS_GROWTH_WINDOW, BUS_HOT_PAIR_SENDS, BUS_THREAD_COUNT, BUS_THREAD_SIZE,
} from './workload.ts'

/** One phase of the bus workload. */
export interface BusPhaseReport {
  /** Send calls made. */
  readonly attempts: number
  /** Calls that delivered an envelope. */
  readonly delivered: number
  /** Calls that escalated at the hop limit. */
  readonly escalated: number
  /** Calls rejected, keyed by `BusError` code. */
  readonly rejected: Readonly<Record<string, number>>
  readonly latencyMs: LatencySummary
  readonly wallMs: number
  readonly cpuMs: number
  /** Median of the first deliveries in the phase, for the growth check. */
  readonly headMedianMs: number
  /** Median of the last deliveries in the phase, for the growth check. */
  readonly tailMedianMs: number
}

/** Result of one isolated sample. */
export interface BusWorkerReport {
  readonly fanout: BusPhaseReport
  readonly limit: BusPhaseReport
  readonly hops: BusPhaseReport
  /** Duration of each complete reply chain. */
  readonly chainMs: LatencySummary
}

type Agent2Member = MemberRef & { readonly kind: 'agent' }

const agent = (name: string): Agent2Member => ({ kind: 'agent', resident: ResidentId(name) })
const sessionOf = (member: Agent2Member): SessionId => SessionId(`bench-session-${member.resident}`)

/** Mounted bus with the stubs that stand in for resident threads and the human inbox. */
interface BusHost {
  readonly bus: AgentBusService
  readonly ctx: Context
  /** Source of the latest envelope delivered to each session. */
  readonly delivered: Map<string, UserMessage['source']>
}

async function mountBus(): Promise<BusHost> {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-11-12T18:00:00.000Z'))
  await mountMemoryStorageDomain(ctx)
  const delivered = new Map<string, UserMessage['source']>()
  const residents = stub<ResidentService>({
    openThread: (id: ResidentId) => {
      const session = SessionId(`bench-session-${id}`)
      return Promise.resolve(stub<Agent>({
        id: session,
        status: 'idle',
        steer: () => {},
        followup: (message: UserMessage) => {
          delivered.set(session, message.source)
        },
      }))
    },
  })
  let inboxItems = 0
  const humanInbox = stub<HumanInboxService>({
    post: item => Promise.resolve({
      ...item, id: `inbox-${++inboxItems}` as InboxItemId, state: 'open', createdAt: clock.now().getTime(), basis: item.basis ?? {}, section: item.section ?? 'inbox',
    }),
  })
  ctx.provide('residents', residents)
  ctx.provide('humanInbox', humanInbox)
  let next = 0
  await ctx.plugin(createAgentBusPlugin({ clock, createId: () => `${++next}` }), BusConfig({}))
  return { bus: ctx.agentBus, ctx, delivered }
}

/** Time one send and classify its result; a rejection other than a typed bus error fails the worker. */
async function timed(
  counts: { delivered: number; escalated: number; rejected: Record<string, number> },
  latencies: number[],
  send: () => Promise<{ readonly disposition: 'delivered' | 'escalated' }>,
): Promise<boolean> {
  const begun = performance.now()
  try {
    const receipt = await send()
    latencies.push(performance.now() - begun)
    if (receipt.disposition === 'escalated') counts.escalated += 1
    else counts.delivered += 1
    return true
  } catch (error: unknown) {
    latencies.push(performance.now() - begun)
    if (!(error instanceof BusError)) throw error
    counts.rejected[error.code] = (counts.rejected[error.code] ?? 0) + 1
    return false
  }
}

function report(
  counts: { delivered: number; escalated: number; rejected: Record<string, number> },
  latencies: readonly number[],
  wallMs: number,
  cpu: NodeJS.CpuUsage,
): BusPhaseReport {
  const window = Math.min(BUS_GROWTH_WINDOW, latencies.length)
  return {
    attempts: latencies.length,
    ...counts,
    latencyMs: summarizeLatencies(latencies),
    wallMs: tenths(wallMs),
    cpuMs: tenths((cpu.user + cpu.system) / 1000),
    headMedianMs: summarizeLatencies(latencies.slice(0, window)).p50,
    tailMedianMs: summarizeLatencies(latencies.slice(-window)).p50,
  }
}

async function fanout(host: BusHost): Promise<BusPhaseReport> {
  const threads: { id: ThreadId; members: Agent2Member[] }[] = []
  for (let thread = 0; thread < BUS_THREAD_COUNT; thread += 1) {
    const members = Array.from({ length: BUS_THREAD_SIZE }, (_, index) => agent(`fan-${thread}-${index}`))
    const opened = await host.bus.openThread(members[0] as Agent2Member, {
      topic: `fan-out ${thread}`, participants: members.slice(1), budgetRef: 'bench-budget',
    })
    threads.push({ id: opened.id, members })
  }
  const counts = { delivered: 0, escalated: 0, rejected: {} as Record<string, number> }
  const latencies: number[] = []
  const cpuStarted = process.cpuUsage()
  const started = performance.now()
  for (let index = 0; index < BUS_FANOUT_SENDS; index += 1) {
    const thread = threads[index % BUS_THREAD_COUNT] as (typeof threads)[number]
    const round = Math.floor(index / BUS_THREAD_COUNT)
    const from = round % BUS_THREAD_SIZE
    const to = (from + 1 + (round % (BUS_THREAD_SIZE - 1))) % BUS_THREAD_SIZE
    await timed(counts, latencies, () => host.bus.send(thread.members[from] as Agent2Member, {
      to: thread.members[to] as Agent2Member, act: 'inform', content: `Synthetic update ${index} for thread ${thread.id}.`, threadId: thread.id,
    }))
  }
  return report(counts, latencies, performance.now() - started, process.cpuUsage(cpuStarted))
}

async function limit(host: BusHost): Promise<BusPhaseReport> {
  const [from, to] = [agent('hot-a'), agent('hot-b')]
  const thread = await host.bus.openThread(from, { topic: 'hot pair', participants: [to], budgetRef: 'bench-budget' })
  const counts = { delivered: 0, escalated: 0, rejected: {} as Record<string, number> }
  const latencies: number[] = []
  const cpuStarted = process.cpuUsage()
  const started = performance.now()
  for (let index = 0; index < BUS_HOT_PAIR_SENDS; index += 1) {
    await timed(counts, latencies, () => host.bus.send(from, {
      to, act: 'request', content: `Synthetic request ${index}.`, threadId: thread.id,
    }))
  }
  return report(counts, latencies, performance.now() - started, process.cpuUsage(cpuStarted))
}

async function hops(host: BusHost): Promise<{ phase: BusPhaseReport; chainMs: LatencySummary }> {
  const directory: BusDirectory = {
    members: () => Promise.resolve([]),
    coordinatorOf: () => Promise.resolve({ kind: 'human', principal: 'bench-owner' }),
    owner: () => Promise.resolve({ kind: 'human', principal: 'bench-owner' }),
  }
  const unregister = host.bus.registerDirectory(directory)
  const counts = { delivered: 0, escalated: 0, rejected: {} as Record<string, number> }
  const latencies: number[] = []
  const chains: number[] = []
  const cpuStarted = process.cpuUsage()
  const started = performance.now()
  for (let chain = 0; chain < BUS_CHAIN_COUNT; chain += 1) {
    const members = Array.from({ length: BUS_CHAIN_LENGTH }, (_, index) => agent(`chain-${chain}-${index}`))
    const thread = await host.bus.openThread(members[0] as Agent2Member, {
      topic: `chain ${chain}`, participants: members.slice(1), budgetRef: 'bench-budget',
    })
    const chainStarted = performance.now()
    for (let step = 0; step < members.length - 1; step += 1) {
      const sender = members[step] as Agent2Member
      const recipient = members[step + 1] as Agent2Member
      const origin = step === 0 ? undefined : sessionOf(sender)
      const sent = await timed(counts, latencies, () => host.bus.send(sender, {
        to: recipient, act: 'request', content: `Hand-off ${step} of chain ${chain}.`, ...step === 0 ? { threadId: thread.id } : {},
      }, origin))
      const source = host.delivered.get(sessionOf(recipient))
      if (!sent || source === undefined) break
      const event = { type: 'user/message', data: { source } } as SessionEvent
      await host.bus.observe({ id: sessionOf(recipient) }, event)
    }
    chains.push(performance.now() - chainStarted)
  }
  const wallMs = performance.now() - started
  unregister()
  return { phase: report(counts, latencies, wallMs, process.cpuUsage(cpuStarted)), chainMs: summarizeLatencies(chains) }
}

assertBuiltBenchmarkRuntime(import.meta.url, {
  '@moonweaveai/cantilune-experimental-agent-bus': import.meta.resolve('@moonweaveai/cantilune-experimental-agent-bus'),
})
const host = await mountBus()
try {
  const fan = await fanout(host)
  const lim = await limit(host)
  const hop = await hops(host)
  console.log(JSON.stringify({ fanout: fan, limit: lim, hops: hop.phase, chainMs: hop.chainMs } satisfies BusWorkerReport))
} finally {
  await host.ctx.fiber.dispose()
}
