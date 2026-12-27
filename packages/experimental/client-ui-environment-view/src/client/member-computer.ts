/**
 * Adding and removing an Agent computer under the signed-in member: the member's own workspace action changes the Agent's
 * charter `environment`, under that member's rights, and the Host then provisions or destroys what the charter says.
 */

import { SSH_IMAGE_DIGEST, SSH_IMAGE_REPOSITORY_PREFIX } from '@moonweaveai/orsus-experimental-environment-ssh/types'
import type { SessionId } from '@moonweaveai/orsus-session'
import { ownComputerEnvironment, providerForSource } from '../computer-charter.ts'
import type { DeskLifecycleRequest } from '../types.ts'
import type { EnvironmentViewRemote } from './model.ts'

/** The parts of the Client workspace store this flow calls. */
export interface MemberWorkspace {
  act(name: 'setAgentEnvironment', input: {
    readonly agent: string
    readonly environment: ReturnType<typeof ownComputerEnvironment> | { readonly mode: 'host' }
  }): Promise<MemberActResult>
  undo(id: string): Promise<unknown>
}

/** Outcome of one member action, as the workspace store reports it. */
export type MemberActResult =
  | { readonly ok: true; readonly id: string }
  | {
    readonly ok: false
    readonly status: string
    readonly reason?: { readonly key: string; readonly params?: Readonly<Record<string, unknown>> }
    readonly error?: { readonly message: string }
  }

/** Copy keys of a refused or impossible charter change. */
export type MemberRefusalKey =
  | 'computer.member.changed' | 'computer.member.unavailable' | 'computer.member.managerOnly' | 'computer.member.refused'

/**
 * Wrap the Host Remote so that `give` and `remove` of an Agent computer first change the charter as the member.
 * The wrapped `deskLifecycle` rejects with a member-readable `Error` when the member's action is refused.
 * @param host - the Host Remote.
 * @param workspace - the member's workspace store, absent in a composition without one.
 * @param refusal - resolves refusal copy in the current locale.
 * @returns the Remote with the member step in `deskLifecycle`.
 */
export function withMemberComputer(
  host: EnvironmentViewRemote,
  workspace: () => MemberWorkspace | undefined,
  refusal: (key: MemberRefusalKey) => string,
): EnvironmentViewRemote {
  const change = async (
    agent: string,
    environment: Parameters<MemberWorkspace['act']>[1]['environment'],
  ): Promise<{ readonly undo: () => Promise<unknown> }> => {
    const store = workspace()
    if (store === undefined) throw new Error(refusal('computer.member.unavailable'))
    const result = await store.act('setAgentEnvironment', { agent, environment })
    if (result.ok) return { undo: () => store.undo(result.id) }
    if (result.reason?.key === 'people.manager-only') throw new Error(refusal('computer.member.managerOnly'))
    const detail = result.reason?.params?.['message'] ?? result.reason?.params?.['detail'] ?? result.error?.message
    throw new Error(typeof detail === 'string' && detail !== '' ? detail : refusal('computer.member.refused'))
  }

  const lifecycle = (call: NonNullable<EnvironmentViewRemote['deskLifecycle']>) => async (
    sessionId: SessionId, request: DeskLifecycleRequest, signal: AbortSignal,
  ) => {
    if (request.action === 'remove' && request.residentId !== undefined) {
      await change(request.residentId, { mode: 'host' })
      return await call(sessionId, request, signal)
    }
    if (request.action !== 'give' || host.listDesks === undefined) return await call(sessionId, request, signal)
    const desks = await host.listDesks(sessionId, signal)
    if (!desks.ok) return desks
    const runtime = desks.value.containerRuntime
    if (request.source === 'local-docker' && !runtime.canProvisionLocalContainer && runtime.canBootstrapLocalContainer !== true) {
      throw new Error(runtime.message || refusal('computer.member.refused'))
    }
    signal.throwIfAborted()
    if (!desks.value.agentsWithoutComputer.some(agent => agent.residentId === request.residentId)) {
      throw new Error(refusal('computer.member.changed'))
    }
    if (request.source === 'remote-ssh' && !request.sshProfileId?.trim()) throw new Error(refusal('computer.member.refused'))
    const provider = providerForSource(request.source, runtime)
    const image = request.source === 'remote-ssh' && request.sshProfileId !== undefined
      ? `${SSH_IMAGE_REPOSITORY_PREFIX}${request.sshProfileId}@${SSH_IMAGE_DIGEST}`
      : undefined
    const changed = await change(request.residentId, ownComputerEnvironment(provider, request.sizePreset, image))
    // A computer that could not be created takes the charter change back, so the same control tries again.
    let created = false
    try {
      // The workspace action commits the charter before returning. Require the Host to confirm it.
      signal.throwIfAborted()
      const current = await host.listDesks(sessionId, signal)
      if (!current.ok) return current
      const assigned = current.value.desks.find(desk => desk.place === 'own' && desk.residentId === request.residentId)
      if (assigned?.provider !== provider) throw new Error(refusal('computer.member.changed'))
      signal.throwIfAborted()
      const result = await call(sessionId, request, signal)
      created = result.ok
      return result
    } finally {
      if (!created) await changed.undo()
    }
  }

  return new Proxy(host, {
    get: (target, key): unknown => key === 'deskLifecycle' && target.deskLifecycle !== undefined
      ? lifecycle(target.deskLifecycle.bind(target))
      : Reflect.get(target, key),
  })
}
