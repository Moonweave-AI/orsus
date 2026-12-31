/** Opt-in Host adapter for Space-authenticated resident profile calls. */

import { mountLocalOrganizationSpace } from './organization.ts'
import {
  acceptInvitationOnHub,
  lookupInvitationOnHub,
  syncWithCoordinationHub,
  type CoordinationHubSession,
} from './hub-sync.ts'
import { SpacePublicLinksController } from './public-link-controller.ts'
import { mountSpaceSaml } from './saml-browser.ts'
import { guardSessionCalls } from './session-guard.ts'
import { createHash, randomBytes } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Branded } from '@moonweaveai/orsus-brand'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ConnectionUnaryPeerResolver, PeerScope } from '@moonweaveai/orsus-client-connection'
import { accountOwnerPrincipalId, resolvePeerLogin, type AccountSpaceOwnerIdentity } from '@moonweaveai/orsus-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import { MAX_CLOCK_DELAY_MS, systemClock, type TimerHandle } from '@moonweaveai/orsus-util-time'
import {
  bootstrapLocalOwner,
  type ConfigInput,
  desktopUserName,
  isLocalOwnerPeer,
  isLoopbackOnlyHost,
  resolveAccountSpaceOwner,
  resolveConfig,
  resolveLocalOwner,
} from './local-owner.ts'
import {
  spaceMemberSearchQueryLimit,
  spaceMemberSearchResultLimit,
  spacePeerCookieName,
  spacePeerInviteLookupRoute,
  spacePeerJoinSpaceRoute,
  spaceCreateEndpoint, spaceListEndpoint,
  spacePeerUnaryEndpoints,
  spacePeerBindRoute,
  spacePeerProofHeader,
  spacePeerProofPattern,
  spacePeerSelectSpaceRoute,
  spacePeerUnbindRoute,
} from './protocol.ts'

import type { SpaceLocalOwnerResult, SpaceMemberSearchPageId, SpaceMemberSearchRequest, SpaceMemberSearchResult } from './protocol.ts'

export { LOCAL_SPACE, mountLocalOrganizationSpace, organizationOwner, organizationSpace } from './organization.ts'
export { acceptInvitationOnHub, lookupInvitationOnHub, publishInvitationToHub, syncWithCoordinationHub } from './hub-sync.ts'
export type { CoordinationAccountHost, CoordinationHubSession, HubAcceptedInvitation, HubInvitationPreview } from './hub-sync.ts'
export { residentProfileEndpoints } from './protocol.ts'
export { Config, isLoopbackOnlyHost, resolveAccountSpaceOwner, resolveConfig, resolveLocalOwner } from './local-owner.ts'
export type { ConfigInput, LocalOwnerConfig } from './local-owner.ts'

/** Verified human Space identity associated with a Host Peer. */
export interface VerifiedSpaceMember {
  readonly kind: 'space-member'
  readonly spaceId: Branded<'SpaceId'>
  readonly principalId: Branded<'SpacePrincipalId'>
}

declare module '@moonweaveai/orsus-typert-protocol' {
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
    resolveLocalSpaceOwner(spaceId?: string): VerifiedSpaceMember | undefined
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

function cookieProof(headers: Headers): string | undefined {
  const raw = headers.get('cookie')
  if (raw === null) return undefined
  for (const part of raw.split(';')) {
    const trimmed = part.trim()
    if (!trimmed.startsWith(`${spacePeerCookieName}=`)) continue
    const value = trimmed.slice(spacePeerCookieName.length + 1)
    if (spacePeerProofPattern.test(value)) return value
  }
  return undefined
}

function proofHash(headers: Headers): string | undefined {
  const proof = headers.get(spacePeerProofHeader) ?? cookieProof(headers)
  return proof === undefined || !spacePeerProofPattern.test(proof) ? undefined : hash(proof)
}

function hash(proof: string): string {
  return createHash('sha256').update(proof).digest('hex')
}

function unauthorized(): Response {
  return new Response('unauthorized', { status: 401, headers: { 'cache-control': 'no-store' } })
}

/** Optional Host account service surface observed for account-bound Space isolation. */
interface OrsusAccountHost {
  getActiveIdentity(): Promise<AccountSpaceOwnerIdentity | null>
  hasRegisteredAccounts(): Promise<boolean>
  sessionVisibleIds?(ids: readonly string[]): Promise<ReadonlySet<string>>
  getCoordinationSession?(): Promise<CoordinationHubSession | null>
}

type AccountBindingState =
  | { readonly mode: 'unrestricted' }
  | { readonly mode: 'local-owner' }
  | { readonly mode: 'signed-out' }
  | { readonly mode: 'account'; readonly identity: AccountSpaceOwnerIdentity; readonly principalId: string }

function readOrsusAccount(ctx: Context): OrsusAccountHost | undefined {
  const service = (ctx as Context & { get(key: 'orsusAccount'): OrsusAccountHost | undefined }).get('orsusAccount')
  if (service === undefined || typeof service.getActiveIdentity !== 'function' || typeof service.hasRegisteredAccounts !== 'function') {
    return undefined
  }
  return service
}

/**
 * Install the Space peer exchange and its exact profile and search routes.
 * @param ctx - the opt-in Host plugin context.
 * @param input - plugin settings; validated here so a direct plugin load fails like a loader load.
 * @returns once the load-time local owner provisioning, when it applies, has finished or failed with a logged error.
 */
export async function apply(ctx: Context, input?: ConfigInput): Promise<void> {
  const { localOwner: owner, saml, publicComments } = resolveConfig(input)
  await mountSpaceSaml(ctx, saml)
  let provisioning: Promise<void> = Promise.resolve()
  let accountState: AccountBindingState = { mode: 'unrestricted' }
  const ownerFor = (spaceId?: string): VerifiedSpaceMember | undefined => {
    if (!owner.enabled || !isLoopbackOnlyHost(ctx) || (spaceId && owner.spaceId && spaceId !== owner.spaceId)) return undefined
    if (accountState.mode === 'signed-out') return undefined
    if (accountState.mode === 'account') {
      return resolveAccountSpaceOwner(
        ctx.spaceRegistry,
        accountState.principalId,
        spaceId ?? owner.spaceId,
        owner.bindOrganization === true,
      )
    }
    return resolveLocalOwner(ctx.spaceRegistry, spaceId === undefined ? owner : { ...owner, spaceId })
  }
  ctx.effect(() => ctx.provide('resolveLocalSpaceOwner', ownerFor))
  ctx.effect(() => () => { ctx.spaceRegistry.setAccountScope({ mode: 'unrestricted' }) }, 'space-peer-auth: account scope reset')
  const syncAccountIdentity = async (identity: AccountSpaceOwnerIdentity | null, hasRegistered?: boolean): Promise<void> => {
    const account = readOrsusAccount(ctx)
    const registered = hasRegistered ?? (identity !== null ? true : (await account?.hasRegisteredAccounts()) === true)
    if (identity !== null) {
      const principalId = accountOwnerPrincipalId(identity.userId)
      let ensuredSpaceId: string | undefined
      if (owner.enabled && isLoopbackOnlyHost(ctx)) {
        // Ensure the owner's Space, active members row, and claimed email invitations exist BEFORE activating scope.
        const { space } = await ctx.spaceRegistry.ensureAccountOwnerSpace({
          userId: identity.userId,
          name: identity.name,
          ...(identity.email === undefined ? {} : { email: identity.email }),
          ...(identity.handle === undefined ? {} : { handle: identity.handle }),
          ...(identity.avatarUrl === undefined ? {} : { avatarUrl: identity.avatarUrl }),
          ...(identity.providers === undefined ? {} : { providers: identity.providers }),
        })
        ensuredSpaceId = space.id
      }
      accountState = { mode: 'account', identity, principalId }
      ctx.spaceRegistry.setAccountScope({ mode: 'account', principalId })
      void syncWithCoordinationHub(ctx, account, identity).catch((error: unknown) => {
        ctx.logger.debug('Coordination Hub Space sync skipped or failed offline.', error)
      })
      if (ensuredSpaceId !== undefined) {
        const currentBound = ctx.get('localOrganizationSpace')?.readOwner()
        if (owner.bindOrganization && ctx.get('localOrganizationSpace')?.setActiveSpace !== undefined) {
          if (currentBound?.principalId !== principalId) {
            await ctx.get('localOrganizationSpace')?.setActiveSpace?.(ensuredSpaceId)
          } else {
            ctx.emit('space/changed', { spaceId: currentBound.spaceId, reason: 'local-organization-bound' })
          }
        } else {
          ctx.emit('space/changed', { spaceId: ensuredSpaceId, reason: 'local-organization-bound' })
        }
      }
      return
    }
    if (registered) {
      if (owner.enabled && isLoopbackOnlyHost(ctx)) {
        // Keep the local Desktop/Host owner operational in an isolated local-owner Space instead of unverified limbo.
        accountState = { mode: 'local-owner' }
        ctx.spaceRegistry.setAccountScope({ mode: 'local-owner' })
        const existingLocal = ctx.spaceRegistry.visibleSpaces(null)
          .find(space => !space.deleted && !space.archived && space.lifecycle === 'active')
        if (existingLocal !== undefined) {
          if (owner.bootstrap && owner.bindOrganization) {
            await ctx.spaceRegistry.provisionLocalOwner(existingLocal.id, desktopUserName())
          }
          if (owner.bindOrganization && ctx.get('localOrganizationSpace')?.setActiveSpace !== undefined) {
            await ctx.get('localOrganizationSpace')?.setActiveSpace?.(existingLocal.id)
          } else {
            ctx.emit('space/changed', { spaceId: existingLocal.id, reason: 'local-organization-bound' })
          }
        } else if (ctx.get('localOrganizationSpace')?.clearActiveSpace !== undefined) {
          ctx.get('localOrganizationSpace')?.clearActiveSpace?.()
        } else {
          ctx.emit('space/changed', { spaceId: '', reason: 'local-organization-bound' })
        }
        return
      }
      accountState = { mode: 'signed-out' }
      ctx.spaceRegistry.setAccountScope({ mode: 'signed-out' })
      if (ctx.get('localOrganizationSpace')?.clearActiveSpace !== undefined) {
        ctx.get('localOrganizationSpace')?.clearActiveSpace?.()
      } else {
        ctx.emit('space/changed', { spaceId: '', reason: 'local-organization-bound' })
      }
      return
    }
    accountState = { mode: 'unrestricted' }
    ctx.spaceRegistry.setAccountScope({ mode: 'unrestricted' })
  }
  const read: LocalOwnerReader = (peer) => {
    if (!owner.enabled || !isLocalOwnerPeer(peer, peer.ctx.root === ctx.root) || !isLoopbackOnlyHost(ctx)) return
    if (accountState.mode === 'signed-out') return
    const identity = owner.bindOrganization ? ctx.get('localOrganizationSpace')?.readOwner() : ownerFor()
    if (identity === undefined) return
    if (owner.waitForOrganizationPages && ctx.get('organizationPagesSpace') !== identity.spaceId) return
    return identity
  }
  if (owner.enabled) {
    ctx.effect(() => {
      localOwnerReaders.add(read)
      return () => { localOwnerReaders.delete(read) }
    }, 'space-peer-auth: local owner binding')
    const stopIdentity = (ctx as Context & {
      on(event: 'orsus-account/identity-changed', listener: (identity: AccountSpaceOwnerIdentity | null) => void): () => void
    }).on('orsus-account/identity-changed', (identity) => {
      provisioning = provisioning.then(() => syncAccountIdentity(identity)).catch((error: unknown) => {
        ctx.logger.error('Could not synchronize Space isolation with the active account.', error)
      })
    })
    ctx.effect(() => stopIdentity, 'space-peer-auth: account identity listener')
    if (owner.bootstrap && isLoopbackOnlyHost(ctx)) {
      ctx.on('space/changed', ({ spaceId, reason }) => {
        if ((!owner.bindOrganization && owner.spaceId === undefined) || reason !== 'space-created' || !isLoopbackOnlyHost(ctx)) return
        if (accountState.mode === 'signed-out') return
        provisioning = provisioning.then(async () => {
          if (!isLoopbackOnlyHost(ctx) || accountState.mode === 'signed-out') return
          if (accountState.mode === 'account') {
            await ctx.spaceRegistry.provisionAccountOwner(spaceId, accountState.identity)
            return
          }
          if (owner.bindOrganization && owner.spaceId === undefined) {
            await ctx.spaceRegistry.provisionLocalOwner(spaceId, desktopUserName())
            return
          }
          await bootstrapLocalOwner(ctx.spaceRegistry, owner, desktopUserName())
        }).catch((error: unknown) => {
          ctx.logger.error('The new Space could not provision its local owner.', error)
        })
      })
      const syncFromMountedAccount = (): void => {
        provisioning = provisioning.then(async () => {
          const account = readOrsusAccount(ctx)
          if (account === undefined) return
          const [activeIdentity, hasRegistered] = await Promise.all([account.getActiveIdentity(), account.hasRegisteredAccounts()])
          if (activeIdentity !== null || hasRegistered) {
            await syncAccountIdentity(activeIdentity, hasRegistered)
          }
        }).catch((error: unknown) => {
          ctx.logger.error('Could not synchronize Space isolation after account mount.', error)
        })
      }
      ctx.inject(['orsusAccount' as never], () => {
        syncFromMountedAccount()
      })
      provisioning = (async () => {
        const account = readOrsusAccount(ctx)
        if (account !== undefined) {
          const [activeIdentity, hasRegistered] = await Promise.all([account.getActiveIdentity(), account.hasRegisteredAccounts()])
          if (activeIdentity !== null || hasRegistered) {
            await syncAccountIdentity(activeIdentity, hasRegistered)
            return
          }
        }
        if (owner.bindOrganization && owner.spaceId === undefined && owner.principalId === undefined) {
          const activeSpaces = ctx.spaceRegistry.listSpaces().filter(space => !space.deleted && !space.archived && space.lifecycle === 'active')
          if (activeSpaces.length === 0) {
            await ctx.spaceRegistry.ensureCleanPersonalSpace(desktopUserName())
            return
          }
        }
        await bootstrapLocalOwner(ctx.spaceRegistry, owner, desktopUserName())
      })().catch((error: unknown) => {
        ctx.logger.error('The local owner member could not be provisioned; sign in as a Space member instead.', error)
      })
      ctx.effect(() => () => provisioning, 'space-peer-auth: local owner bootstrap')
    }
  }
  ctx.provide('verifiedSpaceMember', verifiedSpaceMember)
  guardSessionCalls(ctx, {
    caller: ({ peer }) => {
      if (isLocalOwnerPeer(peer, peer.ctx.root === ctx.root)) {
        if (accountState.mode === 'account') return { kind: 'person', principalId: accountState.principalId, local: true }
        const owner = verifiedSpaceMember(peer)
        return owner === undefined ? { kind: 'host' } : { kind: 'host', principalId: owner.principalId }
      }
      const member = verifiedSpaceMember(peer)
      return member === undefined ? { kind: 'unknown' } : { kind: 'person', principalId: member.principalId, local: false }
    },
    ownsSession: async (sessionId) => {
      const account = readOrsusAccount(ctx)
      if (account?.sessionVisibleIds === undefined) return true
      return (await account.sessionVisibleIds([sessionId])).has(sessionId)
    },
  })
  ctx.plugin(SpaceMemberSearchController)
  ctx.plugin(SpacePublicLinksController, publicComments)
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
    const leaseMs = Math.max(0, login.expiresAt - systemClock.now().getTime())
    const maxAgeSec = Math.max(0, Math.floor(leaseMs / 1000))
    const secure = ctx.get('webServer')?.protocol === 'https:' ? '; Secure' : ''
    return Response.json({ proof, leaseMs }, {
      headers: {
        'cache-control': 'no-store',
        'set-cookie': `${spacePeerCookieName}=${proof}; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax; HttpOnly${secure}`,
      },
    })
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
      return new Response(null, {
        status: 204,
        headers: {
          'cache-control': 'no-store',
          'set-cookie': `${spacePeerCookieName}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly`,
        },
      })
    },
  })
  ctx.connection.fetch.register({
    path: spacePeerInviteLookupRoute,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch(request) {
      const url = new URL(request.url, 'http://local.test')
      const token = url.searchParams.get('token') ?? ''
      const invite = ctx.spaceRegistry.lookupInvitationByToken(token)
      if (invite !== undefined) {
        return Response.json({ invitation: invite }, { headers: { 'cache-control': 'no-store' } })
      }
      const remoteInvite = await lookupInvitationOnHub(readOrsusAccount(ctx), token.trim())
      if (remoteInvite !== null) {
        return Response.json({ invitation: remoteInvite }, { headers: { 'cache-control': 'no-store' } })
      }
      return new Response('not-found', { status: 404, headers: { 'cache-control': 'no-store' } })
    },
  })
  ctx.connection.fetch.register({
    path: spacePeerJoinSpaceRoute,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      let token = ''
      try {
        const body: unknown = await request.json()
        if (typeof body === 'object' && body !== null && 'token' in body && typeof body.token === 'string') {
          token = body.token.trim()
        }
      } catch {
        // Malformed JSON request body is rejected below.
      }
      if (token === '') {
        return new Response('bad-request', { status: 400, headers: { 'cache-control': 'no-store' } })
      }
      await provisioning
      const currentState = readAccountState()
      const identity = currentState.mode === 'account'
        ? currentState.identity
        : await readOrsusAccount(ctx)?.getActiveIdentity() ?? null
      if (identity === null) return unauthorized()
      try {
        const joined = await ctx.spaceRegistry.acceptInvitationByToken(token, identity)
        if (owner.bindOrganization && ctx.get('localOrganizationSpace')?.setActiveSpace !== undefined) {
          await ctx.get('localOrganizationSpace')?.setActiveSpace?.(joined.spaceId)
        }
        return Response.json({ joined }, { headers: { 'cache-control': 'no-store' } })
      } catch (localError: unknown) {
        const account = readOrsusAccount(ctx)
        const bareToken = /(?:orsus:\/\/join\/|#\/join\/|\/join\/)([A-Za-z0-9_-]{6,128})/u.exec(token)?.[1] ?? token
        const hubAccepted = await acceptInvitationOnHub(account, bareToken)
        if (hubAccepted !== null) {
          await syncWithCoordinationHub(ctx, account, identity)
          const principalId = accountOwnerPrincipalId(identity.userId)
          if (ctx.spaceRegistry.getSpace(hubAccepted.spaceId) === undefined) {
            await ctx.spaceRegistry.syncHubSpace({
              id: hubAccepted.spaceId,
              title: hubAccepted.spaceTitle,
              ownerUserId: identity.userId,
              members: [{ ...identity, role: hubAccepted.role }],
            })
          }
          if (owner.bindOrganization && ctx.get('localOrganizationSpace')?.setActiveSpace !== undefined) {
            await ctx.get('localOrganizationSpace')?.setActiveSpace?.(hubAccepted.spaceId)
          }
          return Response.json(
            { joined: { spaceId: hubAccepted.spaceId, principalId, role: hubAccepted.role } },
            { headers: { 'cache-control': 'no-store' } },
          )
        }
        const message = localError instanceof Error ? localError.message : 'Invitation could not be accepted.'
        return Response.json({ error: message }, { status: 400, headers: { 'cache-control': 'no-store' } })
      }
    },
  })
  ctx.connection.fetch.register({
    path: spacePeerSelectSpaceRoute,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      if (!owner.enabled || !isLoopbackOnlyHost(ctx) || accountState.mode === 'signed-out') return unauthorized()
      let spaceId: string | undefined
      try {
        const body: unknown = await request.json()
        if (typeof body === 'object' && body !== null && 'spaceId' in body && typeof body.spaceId === 'string') {
          const trimmed = body.spaceId.trim()
          if (trimmed.length > 0 && !/\s/.test(trimmed)) spaceId = trimmed
        }
      } catch {
        // Malformed JSON request body is rejected below.
      }
      if (spaceId === undefined) {
        return new Response('bad-request', { status: 400, headers: { 'cache-control': 'no-store' } })
      }
      if (owner.spaceId !== undefined && owner.spaceId !== spaceId) {
        return new Response('forbidden', { status: 403, headers: { 'cache-control': 'no-store' } })
      }
      await provisioning
      if ((accountState.mode === 'unrestricted' || accountState.mode === 'local-owner') && owner.bootstrap && owner.bindOrganization) {
        await ctx.spaceRegistry.provisionLocalOwner(spaceId, desktopUserName())
      }
      const selected = owner.bindOrganization && ctx.get('localOrganizationSpace')?.setActiveSpace !== undefined
        ? await ctx.get('localOrganizationSpace')?.setActiveSpace?.(spaceId)
        : ownerFor(spaceId)
      if (selected === undefined) {
        return new Response('forbidden', { status: 403, headers: { 'cache-control': 'no-store' } })
      }
      return Response.json(
        { owner: { spaceId: selected.spaceId, principalId: selected.principalId } },
        { headers: { 'cache-control': 'no-store' } },
      )
    },
  })
  const scopedPeer: ConnectionUnaryPeerResolver = (headers, transportPeer) => {
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- other packages merge non-owner kinds into PrincipalMap.
    if (transportPeer.principal.kind !== 'owner') return undefined
    const key = proofHash(headers)
    if (key === undefined) {
      if (headers.has(spacePeerProofHeader)) return undefined
      return read(transportPeer) === undefined ? undefined : {
        peer: transportPeer,
        isCurrent: () => read(transportPeer) !== undefined,
      }
    }
    const binding = bindings.get(key)
    if (binding === undefined) return undefined
    const isCurrent = (): boolean => {
      if (bindings.get(key) !== binding) return false
      if (binding.isCurrent()) return true
      void remove(key)
      return false
    }
    return isCurrent() ? { peer: binding.peer, isCurrent } : undefined
  }
  const ownResolver: ReadonlySet<string> = new Set([spaceListEndpoint, spaceCreateEndpoint])
  ctx.connection.rpc.scopeUnaryPeer(spacePeerUnaryEndpoints.filter(endpoint => !ownResolver.has(endpoint)), scopedPeer)
  // A member picks the Space before signing in to it, so the list also answers an authenticated browser without a current
  // proof, including one that still sends the cookie of an ended sign-in.
  ctx.connection.rpc.scopeUnaryPeer([spaceListEndpoint], (headers, transportPeer) => {
    const scoped = scopedPeer(headers, transportPeer)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- other packages merge non-owner kinds into PrincipalMap.
    if (scoped !== undefined || transportPeer.principal.kind !== 'owner' || headers.has(spacePeerProofHeader)) return scoped
    return { peer: transportPeer, isCurrent: () => true }
  })
  // Without a Space there is no member to bind, so the owner's own page on this computer may create one unbound.
  const mayCreateUnbound = (peer: PeerScope): boolean => owner.enabled && accountState.mode !== 'signed-out'
    && isLocalOwnerPeer(peer, peer.ctx.root === ctx.root) && isLoopbackOnlyHost(ctx)
  ctx.connection.rpc.scopeUnaryPeer([spaceCreateEndpoint], (headers, transportPeer) => {
    const scoped = scopedPeer(headers, transportPeer)
    if (scoped !== undefined || headers.has(spacePeerProofHeader) || !mayCreateUnbound(transportPeer)) return scoped
    return { peer: transportPeer, isCurrent: () => mayCreateUnbound(transportPeer) }
  })
  const readAccountState = (): typeof accountState => accountState
  await provisioning
  if (owner.bindOrganization) {
    await ctx.inject(['storageDomain'], mountLocalOrganizationSpace).await()
    // Re-bind the active Space after localOrganizationSpace mounts so an account that synced during early
    // provisioning binds immediately and notifies connected clients via `space/changed`.
    if (owner.enabled && isLoopbackOnlyHost(ctx)) {
      const currentState = readAccountState()
      if (currentState.mode === 'account') {
        await syncAccountIdentity(currentState.identity, true)
      } else if (currentState.mode === 'local-owner') {
        await syncAccountIdentity(null, true)
      } else if (currentState.mode === 'signed-out') {
        ctx.get('localOrganizationSpace')?.clearActiveSpace?.()
      } else {
        const bound = ctx.get('localOrganizationSpace')?.readOwner()
        if (bound !== undefined) {
          ctx.emit('space/changed', { spaceId: bound.spaceId, reason: 'local-organization-bound' })
        }
      }
    }
  }
}
