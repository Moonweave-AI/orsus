/** Typed fakes shared by the host specs. */
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { brandString } from '@moonweaveai/dsh-brand'
import type { EnvironmentBinding, EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { SessionId } from '@moonweaveai/dsh-session'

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
