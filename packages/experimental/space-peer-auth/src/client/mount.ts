/** Client lifecycle for the optional Space member peer and its generated Remote. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-experimental-space-peer-auth/remote'
import type { TypertRemoteContribution } from '@moonweaveai/orsus-typert-protocol'
import type { SpaceMemberPeerBinding, SpaceMemberPeerLease } from '@moonweaveai/orsus-client-ui-space/src/client/member-peer.ts'
import { createLocalOwnerBinding } from './local-owner.ts'
import type { ConnectionHandle, ConnectionHttp } from '@moonweaveai/orsus-client-connection/client'
import {
  spacePeerUnaryEndpoints,
  spacePeerBindRoute,
  spacePeerProofHeader,
  spacePeerProofPattern,
  spacePeerSelectSpaceRoute,
  spacePeerTokenStorageKey,
  spacePeerUnbindRoute,
} from '../protocol.ts'
import type { SpaceLocalOwnerResult } from '../protocol.ts'

/** Client Connection and Remote loader used by the member peer provider. */
export const inject = ['connection', 'remote']

/**
 * Mount generated search and provide a Space sign-in exchange for this Client.
 * @param ctx - Client plugin context.
 * @param contribution - the generated Space member Remote.
 * @returns disposer withdrawing authorization before the Remote.
 */
export async function mountSpacePeerAuth(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const connection = ctx.get('connection') as ConnectionHandle
  const owner = new AbortController()
  ctx.effect(() => () => { owner.abort() }, 'space-peer-auth: Client lifetime')
  const unmountRemote = await ctx.remote.$mount(contribution)
  const memberBinding = ctx.inject(['remote.spaceMemberSearch'], (searchCtx) => {
    const search = searchCtx.remote.spaceMemberSearch
    const memberPeer: SpaceMemberPeerBinding = {
      bind: async (token, signal) => {
        if (connection.generation.getSnapshot() === undefined) throw new SpacePeerBindError('connection-unavailable')
        const binding = new AbortController()
        const scope = AbortSignal.any([owner.signal, signal, binding.signal])
        scope.throwIfAborted()
        const stop = connection.generation.subscribe(() => { binding.abort() })
        scope.addEventListener('abort', stop, { once: true })
        try {
          await bindSpacePeerUntil(connection, token, scope, binding)
          return memberLease(search, scope)
        } catch (error: unknown) {
          binding.abort()
          throw error
        }
      },
    }
    const unprovideMember = searchCtx.provide('spaceMemberPeerBinding', memberPeer)
    const unprovideOwner = searchCtx.provide('spaceLocalOwnerBinding', createLocalOwnerBinding(connection.generation, search, owner.signal,
      refresh => searchCtx.remote.$on('space/changed', ({ reason }) => {
        if (['space-created', 'member', 'space-archived', 'space-deleted', 'space-restored', 'org-pages-bound', 'local-organization-bound'].includes(reason)) refresh()
      }), connection.state, async (spaceId, signal) => {
        const http = connection.http
        if (http === undefined) return undefined
        const response = await http.fetch(spacePeerSelectSpaceRoute.slice(1), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ spaceId }),
          cache: 'no-store',
          redirect: 'error',
          signal,
        })
        if (!response.ok) return undefined
        const parsed: unknown = await response.json()
        if (typeof parsed !== 'object' || parsed === null || !('owner' in parsed)) return undefined
        return parsed as SpaceLocalOwnerResult
      }))
    return () => { unprovideOwner(); unprovideMember() }
  })
  await memberBinding.await()
  return async () => {
    owner.abort()
    await memberBinding.dispose()
    await unmountRemote()
  }
}

function memberLease(remote: Context['remote']['spaceMemberSearch'], scope: AbortSignal): SpaceMemberPeerLease {
  return {
    signal: scope,
    search: async (query, signal) => {
      const pending = AbortSignal.any([scope, signal])
      pending.throwIfAborted()
      const result = await remote.search({ query }, pending)
      pending.throwIfAborted()
      if (!result.ok) throw result.error
      return new Set(result.value.pageIds.map(id => `space:${id}`))
    },
  }
}

/** Expected failures opening or releasing a Space-bound connection. */
export class SpacePeerBindError extends Error {
  override readonly name = 'SpacePeerBindError'

  /** @param code - unavailable Connection or carrier, refused exchange, malformed proof, or failed release. */
  constructor(readonly code: 'connection-unavailable' | 'unsupported-carrier' | 'bind-refused' | 'invalid-proof' | 'unbind-failed') {
    super(`Space peer: ${code}`)
  }
}

/**
 * Bind the current Space login to this Client's profile RPCs. Aborting the identity scope
 * immediately removes local authorization and ends in-flight calls. An obsolete exchange
 * releases any issued proof without installing it.
 * @param connection - Client Connection carrying native Web or Worker unary requests.
 * @param token - token returned by the existing Space sign-in, used only for this exchange.
 * @param signal - lifetime of the current Space identity, ended on switch, sign-out, or disposal.
 * @returns asynchronous, idempotent closure for explicitly ending the binding.
 */
export async function bindSpacePeer(connection: ConnectionHandle, token: string, signal: AbortSignal): Promise<() => Promise<void>> {
  const lifetime = new AbortController()
  return bindSpacePeerUntil(connection, token, AbortSignal.any([signal, lifetime.signal]), lifetime)
}

function persistMemberToken(token: string | null): void {
  try {
    if (typeof globalThis.localStorage === 'undefined') return
    if (token === null) globalThis.localStorage.removeItem(spacePeerTokenStorageKey)
    else globalThis.localStorage.setItem(spacePeerTokenStorageKey, token)
  } catch {
    // Storage may be unavailable in private browsing or non-DOM test environments.
  }
}

/**
 * Read a previously persisted Space member session token from browser storage for reload restoration.
 * @returns the stored member token, or null when absent or unavailable.
 */
export function readPersistedSpacePeerToken(): string | null {
  try {
    if (typeof globalThis.localStorage === 'undefined') return null
    const value = globalThis.localStorage.getItem(spacePeerTokenStorageKey)
    return value !== null && value.trim() !== '' ? value : null
  } catch {
    // Storage may be unavailable in private browsing or non-DOM test environments.
    return null
  }
}

async function bindSpacePeerUntil(
  connection: ConnectionHandle, token: string, signal: AbortSignal, lifetime: AbortController,
): Promise<() => Promise<void>> {
  signal.throwIfAborted()
  const http = connection.http
  if (http === undefined) throw new SpacePeerBindError('unsupported-carrier')
  const started = performance.now()
  const { proof, leaseMs } = await exchange(http, token)
  if (leaseMs === undefined || signal.aborted) {
    if (!signal.aborted) persistMemberToken(token)
    return authorize(http, proof, signal)
  }

  const remaining = Math.floor(leaseMs - (performance.now() - started))
  if (remaining <= 0) {
    lifetime.abort()
    return authorize(http, proof, signal)
  }
  const timer = setTimeout(() => { lifetime.abort() }, remaining)
  const stop = (): void => { clearTimeout(timer) }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const close = await authorize(http, proof, signal)
    persistMemberToken(token)
    return () => {
      persistMemberToken(null)
      signal.removeEventListener('abort', stop)
      stop()
      return close()
    }
  } catch (error) {
    signal.removeEventListener('abort', stop)
    stop()
    throw error
  }
}

async function exchange(http: ConnectionHttp, token: string): Promise<{ proof: string; leaseMs?: number }> {
  let response: Response
  try {
    response = await http.fetch(spacePeerBindRoute.slice(1), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      redirect: 'error',
    })
  } catch {
    throw new SpacePeerBindError('bind-refused')
  }
  if (!response.ok) throw new SpacePeerBindError('bind-refused')
  try {
    const value: unknown = await response.json()
    if (typeof value === 'object' && value !== null && 'proof' in value) {
      const { proof } = value
      if (typeof proof === 'string' && spacePeerProofPattern.test(proof)) {
        const leaseMs = 'leaseMs' in value ? value.leaseMs : undefined
        if (leaseMs === undefined) return { proof }
        if (typeof leaseMs === 'number' && Number.isSafeInteger(leaseMs) && leaseMs >= 0 && leaseMs <= 2_147_483_647) {
          return { proof, leaseMs }
        }
      }
    }
  } catch {
    throw new SpacePeerBindError('invalid-proof')
  }
  throw new SpacePeerBindError('invalid-proof')
}

async function unbind(http: ConnectionHttp, proof: string): Promise<void> {
  let response: Response
  try {
    response = await http.fetch(spacePeerUnbindRoute.slice(1), {
      method: 'POST',
      headers: { [spacePeerProofHeader]: proof },
      cache: 'no-store',
      redirect: 'error',
    })
  } catch {
    throw new SpacePeerBindError('unbind-failed')
  }
  if (response.status !== 204) throw new SpacePeerBindError('unbind-failed')
}

async function authorize(http: ConnectionHttp, proof: string, scope: AbortSignal): Promise<() => Promise<void>> {
  if (scope.aborted) {
    await unbind(http, proof)
    scope.throwIfAborted()
  }
  const headers = new Headers({ [spacePeerProofHeader]: proof })
  const lifetime = new AbortController()
  let release: () => void
  try {
    release = http.authorizeUnary(spacePeerUnaryEndpoints, { headers, signal: lifetime.signal })
  } catch (error) {
    await unbind(http, proof)
    throw error
  }
  return ownedBinding(http, scope, lifetime, headers, release)
}

function ownedBinding(
  http: ConnectionHttp,
  scope: AbortSignal,
  lifetime: AbortController,
  headers: Headers,
  release: () => void,
): () => Promise<void> {
  let completion = Promise.resolve()
  const close = (): Promise<void> => {
    const proof = headers.get(spacePeerProofHeader)
    if (proof === null) return completion
    headers.delete(spacePeerProofHeader)
    persistMemberToken(null)
    scope.removeEventListener('abort', onAbort)
    release()
    completion = unbind(http, proof)
    lifetime.abort()
    return completion
  }
  const onAbort = (): void => {
    void close().catch(() => {
      console.warn('Space peer release did not reach the Host. Local access ended. The Host binding still expires with its source login.')
    })
  }
  scope.addEventListener('abort', onAbort, { once: true })
  return close
}
