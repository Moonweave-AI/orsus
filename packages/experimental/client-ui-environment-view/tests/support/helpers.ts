/** Typed fakes shared by the host specs. */
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import {
  InputLeaseController,
  SupervisedBrowserRegistry,
  type EnvironmentBinding,
  type EnvironmentId,
  type EnvironmentOwner,
} from '@moonweaveai/orsus-experimental-environment'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { Clock } from '@moonweaveai/orsus-util-time'

/**
 * Build a fake that provides only the members a test exercises.
 * @param members - the members the code under test reads.
 * @returns the fake, typed as the full interface.
 */
export function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

export const sid = (value: string): SessionId => brandString<SessionId>(value)
export const eid = (value: string): EnvironmentId => brandString<EnvironmentId>(value)

/** Environment placement of a fake Agent. */
export interface Place {
  readonly isolation: 'same-world' | 'container' | 'vm' | 'remote'
  readonly display: 'available' | 'none'
  readonly environmentId?: EnvironmentId
}

/** A fake Agent whose Session records appended events. */
export interface FakeAgent {
  readonly agent: Agent
  readonly appended: Array<{ readonly type: string; readonly data: unknown }>
}

/**
 * Create a fake Agent.
 * @param id - Session id.
 * @returns the Agent and the events its Session received.
 */
export function agentOf(id: string): FakeAgent {
  const appended: FakeAgent['appended'] = []
  const agent = fakeOf<Agent>({
    id: sid(id), ctx: new Context(),
    session: { append: (type: string, data: unknown) => { appended.push({ type, data }) } },
  })
  return { agent, appended }
}

/**
 * Build the fake `environmentBindings` service.
 * @param places - placement per Agent; an Agent without one is unbound.
 * @returns the service.
 */
export function bindingsOf(places: Map<Agent, Place>): Context['environmentBindings'] {
  return fakeOf<Context['environmentBindings']>({
    current: (agent: Agent) => {
      const place = places.get(agent)
      if (place === undefined) return undefined
      return fakeOf<EnvironmentBinding>({
        data: { environmentId: place.environmentId ?? eid('env-a'), provider: 'docker', os: 'linux', isolation: place.isolation, display: place.display, workspacePath: '/work' },
      })
    },
  })
}

/** A request-context registration the takeover summary installed, as the fake prompt registry saw it. */
export interface RegisteredContext {
  readonly name: string
  readonly order: number
  readonly text: (context: { readonly agent?: Agent | undefined }) => string
}

/** Fakes of `systemPrompt` and `sessionProjections` that remember what the takeover service registers. */
export interface RequestContextFakes {
  readonly contexts: RegisteredContext[]
  readonly projections: Array<{
    key: string
    init: () => unknown
    apply: (state: unknown, event: { type: string; data: unknown }) => unknown
  }>
}

/**
 * Provide the services the takeover service registers its summary context with.
 * @param ctx - Host context.
 * @param stateOf - answers projection reads; defaults to no state.
 * @returns what was registered.
 */
export function provideRequestContext(ctx: Context, stateOf: () => unknown = () => undefined): RequestContextFakes {
  const fakes: RequestContextFakes = { contexts: [], projections: [] }
  ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
    getContextOrder: () => 100,
    context: (entry: RegisteredContext) => { fakes.contexts.push(entry); return () => {} },
  }))
  ctx.provide('sessionProjections', fakeOf<Context['sessionProjections']>({
    register: (definition: RequestContextFakes['projections'][number]) => { fakes.projections.push(definition); return () => {} },
    stateOf,
  }))
  return fakes
}

/**
 * Build a fake `ctx.environments` backed by real {@link InputLeaseController} and {@link SupervisedBrowserRegistry}.
 * @param clock - clock owning drain timers.
 * @param extra - additional fake members such as `ensureGui`, `touchGui`, or `lease`.
 * @returns the fake service and its underlying input-lease controller.
 */
export function environmentsOf(
  clock: Clock,
  extra: { [K in keyof Context['environments']]?: unknown } = {},
): { readonly service: Context['environments']; readonly inputLeases: InputLeaseController; readonly supervisedBrowsers: SupervisedBrowserRegistry } {
  const inputLeases = new InputLeaseController(clock)
  const supervisedBrowsers = new SupervisedBrowserRegistry()
  const service = fakeOf<Context['environments']>({
    setIdleSuspendDefault: () => undefined,
    acquireInputLease: (id: EnvironmentId, op: { provider: string; holderId?: string }) =>
      inputLeases.acquireInputLease(id, op),
    beginExclusiveInput: (
      id: EnvironmentId,
      owner: string,
      opts?: Parameters<InputLeaseController['beginExclusiveInput']>[2],
    ) => inputLeases.beginExclusiveInput(id, owner, opts),
    endExclusiveInput: (
      id: EnvironmentId,
      token: Parameters<InputLeaseController['endExclusiveInput']>[1],
      returnReason?: Parameters<InputLeaseController['endExclusiveInput']>[2],
    ) => inputLeases.endExclusiveInput(id, token, returnReason),
    isInputBlocked: (id: EnvironmentId) => inputLeases.isInputBlocked(id),
    activeInputCount: (id: EnvironmentId) => inputLeases.activeInputCount(id),
    registerSupervisedBrowser: (browser: Parameters<SupervisedBrowserRegistry['register']>[0]) => supervisedBrowsers.register(browser),
    getSupervisedBrowser: (id: EnvironmentId, owner?: EnvironmentOwner) => supervisedBrowsers.get(id, owner),
    listSupervisedBrowsers: (id: EnvironmentId) => supervisedBrowsers.list(id),
    ...extra,
  })
  return { service, inputLeases, supervisedBrowsers }
}
