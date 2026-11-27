/** Opt-in Host adapter for Space-authenticated resident profile calls. */

import { mountLocalOrganizationSpace } from './organization.ts'
import { SpacePublicLinksController } from './public-link-controller.ts'
import { mountSpaceSaml } from './saml-browser.ts'
import { createHash, randomBytes } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { PeerScope } from '@moonweaveai/dsh-client-connection'
import { resolvePeerLogin } from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { MAX_CLOCK_DELAY_MS, systemClock, type TimerHandle } from '@moonweaveai/dsh-util-time'
import {
  bootstrapLocalOwner,
  type ConfigInput,
  desktopUserName,
  isLocalOwnerPeer,
  isLoopbackOnlyHost,
  resolveConfig,
  resolveLocalOwner,
} from './local-owner.ts'
import {
  spaceMemberSearchQueryLimit,
  spaceMemberSearchResultLimit,
  spacePeerUnaryEndpoints,
  spacePeerBindRoute,
  spacePeerProofHeader,
  spacePeerProofPattern,
  spacePeerUnbindRoute,
} from './protocol.ts'

import type { SpaceLocalOwnerResult, SpaceMemberSearchPageId, SpaceMemberSearchRequest, SpaceMemberSearchResult } from './protocol.ts'

export { LOCAL_SPACE, mountLocalOrganizationSpace, organizationOwner, organizationSpace } from './organization.ts'
export { residentProfileEndpoints } from './protocol.ts'
export { Config, isLoopbackOnlyHost, resolveConfig, resolveLocalOwner } from './local-owner.ts'
export type { ConfigInput, LocalOwnerConfig } from './local-owner.ts'

/** Verified human Space identity associated with a Host Peer. */
export interface VerifiedSpaceMember {
  readonly kind: 'space-member'
  readonly spaceId: Branded<'SpaceId'>
  readonly principalId: Branded<'SpacePrincipalId'>
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The current request lacks a live verified member. */
    'space-member-search/unauthenticated': {}
  }
}

/** The Host services used by the Space peer adapter. */
export const inject = ['connection', 'spaceRegistry']

interface Binding {
  readonly peer: PeerScope
  readonly identity: VerifiedSpaceMember
  readonly isCurrent: () => boolean
  readonly cancelExpiry: () => void
}

const verifiedPeers = new WeakMap<PeerScope, Binding>()

/** Reads the local owner identity one Host grants to its unrestricted owner Peers. */
type LocalOwnerReader = (peer: PeerScope) => VerifiedSpaceMember | undefined

const localOwnerReaders = new Set<LocalOwnerReader>()

/**
 * Read the Space owner member that a Host binds to an unrestricted local owner Peer, ignoring any sign-in binding.
 * @param peer - the actual Peer from the Host invocation.
 * @returns the owner identity, or undefined when no local owner binding applies to this Peer.
 */
function localOwnerOf(peer: PeerScope): VerifiedSpaceMember | undefined {
  for (const read of localOwnerReaders) {
    const identity = read(peer)
    if (identity !== undefined) return identity
  }
  return undefined
}

/**
 * Read the active human Space identity for an exact authenticated Host Peer.
 * A Peer scoped by an explicit sign-in answers only for that sign-in. An unrestricted owner Peer of a Host that
 * accepts only loopback authorities answers with the Space's single human owner member, read at call time.
 * @param peer - the actual Peer from the Host invocation.
 * @returns its verified identity, or undefined if the binding is absent or ended.
 */
export function verifiedSpaceMember(peer: PeerScope): VerifiedSpaceMember | undefined {
  if (peer.signal.aborted) return undefined
  const binding = verifiedPeers.get(peer)
  if (binding !== undefined) return binding.isCurrent() ? binding.identity : undefined
  return localOwnerOf(peer)
}

/** Expose ordinary Space page search to a verified human member peer. */
export class SpaceMemberSearchController extends TypertRemoteService {
  /** @param ctx - Host context with the Space registry. */
  constructor(ctx: Context) {
    super(ctx, 'spaceMemberSearch')
  }

  /**
   * Find authorized ordinary pages in the Space bound to the caller.
   * @param request - query only.
   * @param signal - cancellation for a superseded request.
   * @returns current authorized page identities.
   */
  @Remote
  search(request: SpaceMemberSearchRequest, signal: AbortSignal): SpaceMemberSearchResult {
    const invocation = this.ctx.invocation
    const member = invocation === undefined ? undefined : verifiedSpaceMember(invocation.peer)
    if (invocation === undefined || member === undefined) throw searchUnauthenticated()
    signal.throwIfAborted()
    const query = searchQuery(request)
    const registry = this.ctx.spaceRegistry
    const ordinary = new Set(registry.ordinaryNavigationPageIds(member.spaceId, member.principalId))
    return {
      pageIds: registry.search(member.spaceId, query, member.principalId)
        .filter(hit => ordinary.has(hit.pageId))
        .slice(0, spaceMemberSearchResultLimit)
        .map(hit => brandString<SpaceMemberSearchPageId>(hit.pageId)),
    }
  }

  /**
   * Report the Space owner member this Connection acts as without a sign-in, so the Client can open member pages.
   * The answer uses the transport Peer only: a proof header is not read here, and a Peer restricted to the member routes
   * cannot call this route.
   * @param signal - cancellation for a superseded request.
   * @returns the bound owner member, or null on a Host or Peer without the automatic binding.
   */
  @Remote
  localOwner(signal: AbortSignal): SpaceLocalOwnerResult {
    signal.throwIfAborted()
    const invocation = this.ctx.invocation
    const identity = invocation === undefined ? undefined : localOwnerOf(invocation.peer)
    return { owner: identity === undefined ? null : { spaceId: identity.spaceId, principalId: identity.principalId } }
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Search scoped to the authenticated member connection. */
    spaceMemberSearch: SpaceMemberSearchController
    /**
     * The member bound to a Host Peer. Provided by this adapter so other Host
     * packages can read the binding without importing its module state.
     */
    verifiedSpaceMember(peer: PeerScope): VerifiedSpaceMember | undefined
    /** Resolve a currently authorized local owner for a trusted Host feature.
     * @param spaceId - Restrict to a previously pinned Space, when supplied.
     * @returns Verified local owner if the deployment and current membership permit it.
     */
    resolveLocalSpaceOwner: (spaceId?: string) => VerifiedSpaceMember | undefined
  }
}

function searchUnauthenticated(): RemoteError<'space-member-search/unauthenticated'> {
  return new RemoteError('space-member-search/unauthenticated', 'An active Space member connection is required', {})
}

function searchQuery(request: unknown): string {
  if (request === null || typeof request !== 'object' || Object.keys(request).length !== 1
    || !('query' in request) || typeof request.query !== 'string') {
    throw new RemoteError('gateway/bad-request', 'Space search requires only a query', {})
  }
  const query = request.query.trim()
  if (query.length === 0 || query.length > spaceMemberSearchQueryLimit || query.includes('\0')) {
    throw new RemoteError('gateway/bad-request', 'Space search query is empty or exceeds its input limits', {})
  }
  return query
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
 * Install the Space peer exchange and its exact profile and search routes.
 * @param ctx - the opt-in Host plugin context.
 * @param input - plugin settings; validated here so a direct plugin load fails like a loader load.
 * @returns once the load-time local owner provisioning, when it applies, has finished or failed with a logged error.
 */
export async function apply(ctx: Context, input?: ConfigInput): Promise<void> {
  const { localOwner: owner, saml } = resolveConfig(input)
  await mountSpaceSaml(ctx, saml)
  let provisioning: Promise<void> = Promise.resolve()
  const ownerFor = (spaceId?: string): VerifiedSpaceMember | undefined => {
    if (!owner.enabled || !isLoopbackOnlyHost(ctx) || (spaceId && owner.spaceId && spaceId !== owner.spaceId)) return undefined
    return resolveLocalOwner(ctx.spaceRegistry, spaceId === undefined ? owner : { ...owner, spaceId })
  }
  ctx.effect(() => ctx.provide('resolveLocalSpaceOwner', ownerFor))
  const read: LocalOwnerReader = (peer) => {
    if (!owner.enabled || !isLocalOwnerPeer(peer, peer.ctx.root === ctx.root) || !isLoopbackOnlyHost(ctx)) return
    const identity = owner.bindOrganization ? ctx.get('localOrganizationSpace')?.readOwner() : resolveLocalOwner(ctx.spaceRegistry, owner)
    if (owner.waitForOrganizationPages && ctx.get('organizationPagesSpace') !== identity?.spaceId) return
    return identity
  }
  if (owner.enabled) {
    ctx.effect(() => {
      localOwnerReaders.add(read)
      return () => { localOwnerReaders.delete(read) }
    }, 'space-peer-auth: local owner binding')
    if (owner.bootstrap && isLoopbackOnlyHost(ctx)) {
      ctx.on('space/changed', ({ reason }) => {
        if ((!owner.bindOrganization && owner.spaceId === undefined) || reason !== 'space-created' || !isLoopbackOnlyHost(ctx)) return
        provisioning = provisioning.then(async () => {
          if (isLoopbackOnlyHost(ctx)) await bootstrapLocalOwner(ctx.spaceRegistry, owner, desktopUserName())
        }).catch((error: unknown) => {
          ctx.logger.error('The new Space could not provision its local owner.', error)
        })
      })
      provisioning = bootstrapLocalOwner(ctx.spaceRegistry, owner, desktopUserName()).then(() => undefined, (error: unknown) => {
        ctx.logger.error('The local owner member could not be provisioned; sign in as a Space member instead.', error)
      })
      ctx.effect(() => () => provisioning, 'space-peer-auth: local owner bootstrap')
    }
  }
  ctx.provide('verifiedSpaceMember', verifiedSpaceMember)
  ctx.plugin(SpaceMemberSearchController)
  ctx.plugin(SpacePublicLinksController)
  const bindings = new Map<string, Binding>()
  const remove = (key: string): Promise<void> => {
    const binding = bindings.get(key)
    if (binding === undefined) return Promise.resolve()
    bindings.delete(key)
    verifiedPeers.delete(binding.peer)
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

  const bindPeer = (request: Request): Response => {
    const token = /^Bearer ([a-f0-9-]{36})$/i.exec(request.headers.get('authorization') ?? '')?.[1]
    if (token === undefined) return unauthorized()
    const login = ctx.spaceRegistry[resolvePeerLogin](token)
    if (login === undefined) return unauthorized()
    const identity = Object.freeze<VerifiedSpaceMember>({
      kind: 'space-member',
      spaceId: brandString<VerifiedSpaceMember['spaceId']>(login.spaceId),
      principalId: brandString<VerifiedSpaceMember['principalId']>(login.principalId),
    })
    const proof = randomBytes(32).toString('hex')
    const key = hash(proof)
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' }, restrictedUnary: spacePeerUnaryEndpoints })
    const binding = { peer, identity, isCurrent: login.isCurrent, cancelExpiry: scheduleExpiry(key, login.expiresAt) }
    bindings.set(key, binding)
    verifiedPeers.set(peer, binding)
    return Response.json({ proof, leaseMs: Math.max(0, login.expiresAt - systemClock.now().getTime()) },
      { headers: { 'cache-control': 'no-store' } })
  }
  ctx.connection.fetch.register({
    path: spacePeerBindRoute,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => new Promise<Response>((resolve) => { resolve(bindPeer(request)) }),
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
  ctx.connection.rpc.scopeUnaryPeer(spacePeerUnaryEndpoints, (headers, transportPeer) => {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- other packages merge non-owner kinds into PrincipalMap.
    if (transportPeer.principal.kind !== 'owner') return undefined
    if (!headers.has(spacePeerProofHeader)) {
      return read(transportPeer) === undefined ? undefined : {
        peer: transportPeer,
        isCurrent: () => read(transportPeer) !== undefined,
      }
    }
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
  await provisioning
  if (owner.bindOrganization) await ctx.inject(['storageDomain'], mountLocalOrganizationSpace).await()
}
