/** Client exchange for the active Space sign-in's unary RPC connection. */

import type { Context } from '@moonweaveai/cordis'
import type { SpaceMemberPeerBinding, SpaceMemberPeerLease } from '@moonweaveai/dsh-client-ui-space/client'
import type { ConnectionHandle, ConnectionHttp } from '@moonweaveai/dsh-client-connection/client'
import {
  spaceMemberSearchEndpoint,
  spaceMemberSearchResultLimit,
  spacePeerUnaryEndpoints,
  spacePeerBindRoute,
  spacePeerProofHeader,
  spacePeerProofPattern,
  spacePeerUnbindRoute,
} from '../protocol.ts'

/** Browser Connection required for Space member authorization. */
export const inject = ['connection']

/**
 * Supply the optional Space sign-in exchange for this Client's Connection.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  const connection = ctx.get('connection') as ConnectionHandle
  const owner = new AbortController()
  ctx.effect(() => () => { owner.abort() }, 'space-peer-auth: Client lifetime')
  const memberPeer: SpaceMemberPeerBinding = {
    bind: async (token, signal) => {
      if (connection.generation.getSnapshot() === undefined) throw new SpacePeerBindError('connection-unavailable')
      const binding = new AbortController()
      const scope = AbortSignal.any([owner.signal, signal, binding.signal])
      scope.throwIfAborted()
      const stop = connection.generation.subscribe(() => { binding.abort() })
      scope.addEventListener('abort', stop, { once: true })
      try {
        await bindSpacePeer(connection, token, scope)
        return memberLease(connection, scope)
      } catch (error: unknown) {
        binding.abort()
        throw error
      }
    },
  }
  ctx.effect(() => ctx.provide('spaceMemberPeerBinding', memberPeer), 'space-peer-auth: Space member sign-in')
}

function memberLease(connection: ConnectionHandle, scope: AbortSignal): SpaceMemberPeerLease {
  return {
    signal: scope,
    search: (query, signal) => searchPages(connection, query, AbortSignal.any([scope, signal])),
  }
}

async function searchPages(connection: ConnectionHandle, query: string, signal: AbortSignal): Promise<ReadonlySet<string>> {
  signal.throwIfAborted()
  const response = await connection.rpc.call('/api', spaceMemberSearchEndpoint, { args: { request: { query } } }, signal)
  if (!response.ok) throw new Error('Space member search failed')
  const value = response.value
  const pageIds = typeof value === 'object' && value !== null && 'pageIds' in value ? value.pageIds : undefined
  if (!Array.isArray(pageIds) || pageIds.length > spaceMemberSearchResultLimit || !pageIds.every((id: unknown) => typeof id === 'string')) {
    throw new Error('Invalid Space member search result')
  }
  return new Set(pageIds.map(id => `space:${id}`))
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
  signal.throwIfAborted()
  const http = connection.http
  if (http === undefined) throw new SpacePeerBindError('unsupported-carrier')
  const proof = await exchange(http, token)
  return authorize(http, proof, signal)
}

async function exchange(http: ConnectionHttp, token: string): Promise<string> {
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
    const proof: unknown = typeof value === 'object' && value !== null && 'proof' in value ? value.proof : undefined
    if (typeof proof === 'string' && spacePeerProofPattern.test(proof)) return proof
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
