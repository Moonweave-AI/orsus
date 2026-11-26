/** In-memory host for A2A tests: the real agent bus over a fake resident registry and inbox. */

import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import type { Agent } from '@moonweaveai/dsh-agent'
import { Config as BusConfig, createAgentBusPlugin } from '@moonweaveai/dsh-experimental-agent-bus'
import type { AgentBusService } from '@moonweaveai/dsh-experimental-agent-bus/types'
import { InboxItemId, type HumanInboxItem, type HumanInboxService, type NewInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import {
  DutyId, ResidentId, type Charter, type DutySpec, type MemberRef, type ResidentId as ResidentIdType, type ResidentView,
} from '@moonweaveai/dsh-experimental-resident/types'
import type { UserMessage } from '@moonweaveai/dsh-llm'
import { SessionId } from '@moonweaveai/dsh-session'
import { A2aGateway, Config, createA2aPlugin, type A2aPluginOptions, type A2aRuntime, type ConfigInput, type GatewayConfig } from '../src/index.ts'
import { a2aTaskDomainSpec } from '../src/schema.ts'

export const TOKENS = { alice: 'tok-alice-0123456789', bob: 'tok-bob-9876543210' } as const

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export const CALLERS = [
  { id: 'alice', tokenSha256: sha256(TOKENS.alice) },
  { id: 'bob', tokenSha256: sha256(TOKENS.bob) },
]

export interface A2aHarness {
  ctx: Context
  clock: FakeClock
  bus: AgentBusService
  ada: MemberRef & { kind: 'agent' }
  eve: MemberRef & { kind: 'agent' }
  followups: UserMessage[]
  steered: UserMessage[]
  inbox: NewInboxItem[]
  views: Map<string, ResidentView>
  failOpen: { error: Error | undefined }
  runtime: A2aRuntime | undefined
  ids: () => string
}

export function view(id: string, state: ResidentView['state'] = 'active'): ResidentView {
  const charter: Partial<Charter> = {
    residentId: ResidentId(id),
    revision: 3,
    purpose: `Purpose of ${id}`,
    duties: [{ id: DutyId('triage'), kind: 'respond', output: 'message' } as DutySpec],
  }
  return { id: ResidentId(id), name: `Resident ${id}`, state, charterRevision: 3, createdAt: 1, charter: charter as Charter }
}

export async function setup(options: {
  a2a?: ConfigInput | false
  bus?: Partial<BusConfig>
  plugin?: Partial<A2aPluginOptions>
  /** Runs before the A2A plugin mounts, to provide optional services. */
  before?: (harness: A2aHarness) => void
} = {}): Promise<A2aHarness> {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-11-13T09:00:00.000Z'))
  await mountMemoryStorageDomain(ctx)
  const ada = { kind: 'agent' as const, resident: ResidentId('ada') }
  const eve = { kind: 'agent' as const, resident: ResidentId('eve') }
  const followups: UserMessage[] = []
  const steered: UserMessage[] = []
  const inbox: NewInboxItem[] = []
  const views = new Map<string, ResidentView>([['ada', view('ada')], ['eve', view('eve')], ['dormant', view('dormant', 'dormant')]])
  const failOpen: { error: Error | undefined } = { error: undefined }
  const residents: Partial<ResidentService> = {
    get: (id: ResidentIdType) => views.get(id),
    openThread: (id: ResidentIdType) => {
      if (failOpen.error !== undefined) return Promise.reject(failOpen.error)
      return Promise.resolve({
        id: SessionId(`sess-${id}`),
        status: 'idle' as const,
        steer: (message: UserMessage) => { steered.push(message) },
        followup: (message: UserMessage) => { followups.push(message) },
      } as Agent)
    },
  }
  const humanInbox: Partial<HumanInboxService> = {
    post: (item: NewInboxItem) => {
      inbox.push(item)
      return Promise.resolve({ ...item, id: InboxItemId(`in-${inbox.length}`), state: 'open', createdAt: 0, basis: {} } as HumanInboxItem)
    },
  }
  ctx.provide('residents', residents as ResidentService)
  ctx.provide('humanInbox', humanInbox as HumanInboxService)
  let next = 0
  const ids = (): string => `${++next}`
  await ctx.plugin(createAgentBusPlugin({ clock, createId: ids }), BusConfig({ ...options.bus }))
  const harness: A2aHarness = {
    ctx, clock, bus: ctx.agentBus, ada, eve, followups, steered, inbox, views, failOpen, runtime: undefined, ids,
  }
  options.before?.(harness)
  if (options.a2a !== false) {
    await ctx.plugin(createA2aPlugin({
      clock,
      createId: ids,
      onReady: (runtime) => { harness.runtime = runtime },
      ...options.plugin,
    }), Config({
      // The fake registry has no Workforce; tests of the required admission set this back to true.
      requireWorkforceAdmission: false,
      residents: [{ id: 'ada' }],
      callers: CALLERS,
      server: { port: 0, publicUrl: 'https://agents.example.com' },
      ...options.a2a,
    }))
  }
  return harness
}

/** Open the task domain and build a gateway directly, for tests that replace a dependency. */
export async function gatewayOver(
  harness: A2aHarness,
  overrides: Partial<ConstructorParameters<typeof A2aGateway>[0]> = {},
  config: Partial<GatewayConfig> = {},
): Promise<A2aGateway> {
  const tasks = await harness.ctx.storageDomain.open(a2aTaskDomainSpec)
  const settings = Config({ residents: [{ id: 'ada' }], ...config })
  return new A2aGateway({
    tasks,
    bus: harness.bus,
    residents: harness.ctx.residents,
    admissionRefusal: () => undefined,
    clock: harness.clock,
    createId: harness.ids,
    config: settings,
    endpoint: id => `https://agents.example.com/a2a/${id}`,
    signer: undefined,
    report: () => {},
    ...overrides,
  })
}

export function rpc(method: string, params: unknown, id: number | string = 1): unknown {
  return { jsonrpc: '2.0', id, method, params }
}

export function userMessage(messageId: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { messageId, role: 'ROLE_USER', parts: [{ text }], ...extra }
}

/** Write a P-256 key file and return its path and public key PEM. */
export function writeKeyFile(curve: 'prime256v1' | 'secp384r1' = 'prime256v1'): { path: string; publicPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: curve })
  const path = join(mkdtempSync(join(tmpdir(), 'a2a-key-')), 'card.pem')
  writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }))
  return { path, publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() }
}

/** The bus with some methods replaced. A spread would drop the prototype methods. */
export function wrapBus(harness: A2aHarness, overrides: Partial<AgentBusService>): AgentBusService {
  return Object.assign(Object.create(harness.bus) as AgentBusService, overrides)
}
