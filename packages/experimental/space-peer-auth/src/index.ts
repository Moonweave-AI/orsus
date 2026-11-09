/** Opt-in Host adapter for Space-authenticated resident profile calls. */

import { createHash, randomBytes } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remote-access'
import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { PeerScope } from '@moonweaveai/dsh-client-connection'
import { resolvePeerLogin } from '@moonweaveai/dsh-space'
import { MAX_CLOCK_DELAY_MS, systemClock, type TimerHandle } from '@moonweaveai/dsh-util-time'
import {
  residentProfileEndpoints,
  spacePeerBindRoute,
  spacePeerProofHeader,
  spacePeerProofPattern,
  spacePeerUnbindRoute,
} from './protocol.ts'

export { residentProfileEndpoints } from './protocol.ts'

/** Verified human Space identity delivered through the Remote invocation's Peer. */
export interface SpaceMemberPrincipal {
  readonly kind: 'space-member'
  readonly spaceId: Branded<'SpaceId'>
  readonly principalId: Branded<'SpacePrincipalId'>
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** A human admitted by Space's sign-in and membership verifier. */
    'space-member': SpaceMemberPrincipal
  }
}

/** The Host services used by the Space peer adapter. */
export const inject = ['connection', 'remoteAccess', 'spaceRegistry']

interface Binding {
  readonly peer: PeerScope
  readonly identity: SpaceMemberPrincipal
  readonly isCurrent: () => boolean
  readonly cancelExpiry: () => void
}

function proofHash(headers: Headers): string | undefined {
  const proof = headers.get(spacePeerProofHeader)
  return proof === null || !spacePeerProofPattern.test(proof) ? undefined : hash(proof)
}

function hash(proof: string): string {
  return createHash('sha256').update(proof).digest('hex')
}

function unauthorized(): Response {
  return new Response('unauthorized', { status: 401, headers: { 'cache-control': 'no-store' } })
}

/**
 * Install exact binding routes and scope the resident profile's unary RPCs.
 * @param ctx - the opt-in Host plugin context.
 */
export function apply(ctx: Context): void {
  const bindings = new Map<string, Binding>()
  const remove = (key: string): Promise<void> => {
    const binding = bindings.get(key)
    if (binding === undefined) return Promise.resolve()
    bindings.delete(key)
    binding.cancelExpiry()
    return binding.peer.dispose()
  }
  const scheduleExpiry = (key: string, expiresAt: number): (() => void) => {
    let timer: TimerHandle
    const schedule = (): void => {
      timer = systemClock.setTimeout(() => {
        if (expiresAt <= systemClock.now().getTime()) return remove(key)
        else schedule()
      }, Math.min(expiresAt - systemClock.now().getTime(), MAX_CLOCK_DELAY_MS))
    }
    schedule()
    return () => { systemClock.clearTimeout(timer) }
  }

  ctx.effect(() => async () => {
    await Promise.all([...bindings.keys()].map(remove))
  }, 'space-peer-auth: bound Peers')
  ctx.on('space/member-removed', async ({ spaceId, principalId }) => {
    const ended: Promise<void>[] = []
    for (const [key, binding] of bindings) {
      if (binding.identity.spaceId === spaceId && binding.identity.principalId === principalId && !binding.isCurrent()) {
        ended.push(remove(key))
      }
    }
    await Promise.all(ended)
  })

  ctx.remoteAccess.registerPolicy('space-member', {
    bindings: () => [{
      resource: { kind: 'global' },
      role: { name: 'resident-profile', resource: 'global', actions: residentProfileEndpoints },
    }],
  })
  ctx.connection.fetch.register({
    path: spacePeerBindRoute,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const token = /^Bearer ([a-f0-9-]{36})$/i.exec(request.headers.get('authorization') ?? '')?.[1]
      if (token === undefined) return unauthorized()
      const login = ctx.spaceRegistry[resolvePeerLogin](token)
      if (login === undefined) return unauthorized()
      const identity = Object.freeze<SpaceMemberPrincipal>({
        kind: 'space-member',
        spaceId: brandString<SpaceMemberPrincipal['spaceId']>(login.spaceId),
        principalId: brandString<SpaceMemberPrincipal['principalId']>(login.principalId),
      })
      const proof = randomBytes(32).toString('base64url')
      const key = hash(proof)
      const peer = ctx.connection.createPeer({ principal: identity, interactions: 'none' })
      bindings.set(key, {
        peer, identity, isCurrent: login.isCurrent,
        cancelExpiry: scheduleExpiry(key, login.expiresAt),
      })
      return Response.json({ proof }, { headers: { 'cache-control': 'no-store' } })
    },
  })
  ctx.connection.fetch.register({
    path: spacePeerUnbindRoute,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const key = proofHash(request.headers)
      if (key !== undefined) await remove(key)
      return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
    },
  })
  ctx.connection.rpc.scopeUnaryPeer(residentProfileEndpoints, (headers, transportPeer) => {
    if (transportPeer.principal.kind !== 'owner') return undefined
    const key = proofHash(headers)
    if (key === undefined) return undefined
    const binding = bindings.get(key)
    if (binding === undefined) return undefined
    const isCurrent = (): boolean => {
      if (bindings.get(key) !== binding) return false
      if (binding.isCurrent()) return true
      void remove(key)
      return false
    }
    return isCurrent() ? { peer: binding.peer, isCurrent } : undefined
  })
}
