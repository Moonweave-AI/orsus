/** Resolution of the local Host owner as the verified Space owner member. */

import { userInfo } from 'node:os'
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type { PeerScope } from '@moonweaveai/orsus-client-connection'
import { isLoopbackHost } from '@moonweaveai/orsus-host-webserver'
import type SpaceRegistry from '@moonweaveai/orsus-space'
import { peerUnaryRestriction } from '@moonweaveai/orsus-typert-protocol'
import z from '@moonweaveai/schemastery'
import type { VerifiedSpaceMember } from './index.ts'
import { proxyList, type PublicCommentLimits } from './public-link-route.ts'
import { resolveSamlBase, type SpaceSamlConfig } from './saml-browser.ts'

/** Deployment settings of the automatic local-owner binding. */
export interface LocalOwnerConfig {
  /** Bind the local Host owner to the Space owner member without a sign-in. Remote-capable Hosts never bind. */
  enabled: boolean
  /** Space the owner binds to; absent selects the only active Space and binds nothing when there are several. */
  spaceId?: string
  /** Owner member the binding names; absent selects the only active human owner member of the Space. */
  principalId?: string
  /**
   * Create one local owner member when the selected Space has no active human owner member.
   * Applies only to loopback-only Hosts, never when `principalId` pins a member, and never when `enabled` is false.
   */
  bootstrap: boolean
  /** Persist the local profile's first authorized Space for organization services. */
  bindOrganization?: boolean
  /** Delay the local browser lease until the profile's organization pages are ready. */
  waitForOrganizationPages?: boolean
}

/** Plugin settings as written in cordis.yml. */
export interface Config {
  /** Automatic local-owner binding. */
  localOwner: LocalOwnerConfig
  /** Browser SAML service provider. Omit to disable enterprise sign-in. */
  saml?: SpaceSamlConfig
  /** Limits of the comments visitors leave on public links. */
  publicComments: PublicCommentLimits
}

/** Settings as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export interface ConfigInput {
  /** Automatic local-owner binding; absent fields take the defaults of {@link LocalOwnerConfig}. */
  readonly localOwner?: Partial<LocalOwnerConfig>
  /** Browser SAML settings. The public base URL is required to enable the routes. */
  readonly saml?: Pick<SpaceSamlConfig, 'publicBaseUrl'> & Partial<SpaceSamlConfig>
  /** Visitor comment limits; absent fields take their defaults. */
  readonly publicComments?: Partial<PublicCommentLimits>
}

/** Loader config. Cross-field rules run in {@link resolveConfig}. */
export const Config: z<ConfigInput, Config> = z.object({
  localOwner: z.object({
    enabled: z.boolean().default(true),
    spaceId: z.string().min(1),
    principalId: z.string().min(1),
    bootstrap: z.boolean().default(true),
    bindOrganization: z.boolean(),
    waitForOrganizationPages: z.boolean(),
  }).default({}),
  saml: z.object({
    publicBaseUrl: z.string().required(),
    attemptLifetimeMs: z.natural().min(1_000).max(900_000).default(300_000),
    maxPendingAttempts: z.natural().min(1).max(1_024).default(128),
    metadataTimeoutMs: z.natural().min(1).max(60_000).default(5_000),
  }).default(undefined as never),
  publicComments: z.object({
    maxTextLength: z.natural().min(1).max(20_000).default(2_000),
    maxNameLength: z.natural().min(1).max(200).default(60),
    perLinkPerHour: z.natural().min(1).max(10_000).default(30),
    perAddressPerHour: z.natural().min(1).max(10_000).default(10),
    maxPerPage: z.natural().min(1).max(10_000).default(200),
    trustedProxies: z.array(z.string()).default([]),
  }),
})

/**
 * Apply defaults and the cross-field rule that a pinned owner member needs a pinned Space.
 * @param input - settings as written in cordis.yml, or undefined when the plugin loads without any.
 * @returns the validated settings.
 * @throws TypeError - when `localOwner.principalId` is set without `localOwner.spaceId`, or a trusted proxy is no address.
 */
export function resolveConfig(input?: ConfigInput): Config {
  const config = Config(input)
  if (config.localOwner.principalId !== undefined && config.localOwner.spaceId === undefined) {
    throw new TypeError('localOwner.principalId requires localOwner.spaceId')
  }
  if (config.saml !== undefined) resolveSamlBase(config.saml.publicBaseUrl)
  proxyList(config.publicComments.trustedProxies)
  return config
}

/**
 * Find the unique human owner member of the selected Space.
 * @param registry - Space ledger read at call time, so removed or archived state ends the binding at once.
 * @param config - owner binding settings.
 * @returns the owner identity, or undefined when no single Space or no single active human owner member is selected.
 */
export function resolveLocalOwner(registry: SpaceRegistry, config: LocalOwnerConfig): VerifiedSpaceMember | undefined {
  const spaceId = selectLocalOwnerSpace(registry, config)
  if (spaceId === undefined) return undefined
  const owners = registry.listMembers(spaceId).filter(member => member.role === 'owner'
    && member.status === 'active' && (config.principalId === undefined || member.principalId === config.principalId)
    && isHumanPrincipal(registry, member.principalId))
  const [member, ...surplusOwners] = owners
  if (member === undefined || surplusOwners.length > 0) return undefined
  return Object.freeze<VerifiedSpaceMember>({
    kind: 'space-member',
    spaceId: brandString<VerifiedSpaceMember['spaceId']>(spaceId),
    principalId: brandString<VerifiedSpaceMember['principalId']>(member.principalId),
  })
}

/**
 * Find an active Space membership for a verified account principal.
 * @param registry - Space ledger read at call time.
 * @param principalId - canonical account principal id (`account-${userId}`).
 * @param spaceId - explicit Space to authorize; absent selects the account's active Space.
 * @param allowMultiple - when true, selects the first owned or accessible Space when several exist.
 * @returns the verified member identity, or undefined when the account has no active membership in that Space.
 */
export function resolveAccountSpaceOwner(
  registry: SpaceRegistry,
  principalId: string,
  spaceId?: string,
  allowMultiple = false,
): VerifiedSpaceMember | undefined {
  if (!isHumanPrincipal(registry, principalId)) return undefined
  const activeSpaces = registry.listSpaces().filter(space => !space.deleted && space.lifecycle === 'active' && !space.archived)
  if (spaceId !== undefined) {
    const target = activeSpaces.find(space => space.id === spaceId)
    if (target === undefined) return undefined
    const member = registry.listMembers(target.id).find(row => row.principalId === principalId && row.status === 'active')
    if (member === undefined) return undefined
    return Object.freeze<VerifiedSpaceMember>({
      kind: 'space-member',
      spaceId: brandString<VerifiedSpaceMember['spaceId']>(target.id),
      principalId: brandString<VerifiedSpaceMember['principalId']>(principalId),
    })
  }
  const accessible = activeSpaces.filter(space => registry.listMembers(space.id)
    .some(row => row.principalId === principalId && row.status === 'active'))
  if (accessible.length === 0) return undefined
  if (!allowMultiple && accessible.length > 1) return undefined
  const preferred = accessible.find(space => registry.listMembers(space.id)
    .some(row => row.principalId === principalId && row.role === 'owner' && row.status === 'active')) ?? accessible[0]
  if (preferred === undefined) return undefined
  return Object.freeze<VerifiedSpaceMember>({
    kind: 'space-member',
    spaceId: brandString<VerifiedSpaceMember['spaceId']>(preferred.id),
    principalId: brandString<VerifiedSpaceMember['principalId']>(principalId),
  })
}

function isHumanPrincipal(registry: SpaceRegistry, principalId: string): boolean {
  return ['local-user', 'account'].includes(registry.getPrincipal(principalId)?.kind ?? '')
}

function selectLocalOwnerSpace(registry: SpaceRegistry, config: LocalOwnerConfig): string | undefined {
  const scope = registry.getAccountScope()
  const spaces = config.spaceId === undefined
    ? registry.listSpaces()
    : registry.listSpaces().filter(space => space.id === config.spaceId)
  const active = spaces.filter((space) => {
    if (space.deleted || space.lifecycle !== 'active' || space.archived) return false
    if (scope.mode === 'local-owner') {
      const hasAccountOwner = registry.listMembers(space.id)
        .some(member => member.role === 'owner' && member.status === 'active'
          && registry.getPrincipal(member.principalId)?.kind === 'account')
      if (hasAccountOwner) return false
    }
    return true
  })
  const [space, ...surplusSpaces] = active
  return space === undefined || surplusSpaces.length > 0 ? undefined : space.id
}

/**
 * Whether no network client other than this machine can reach the Host: its Connection accepts no remote authority
 * and its Web server, when one is mounted, is bound to a loopback address. A Host without a Web server has no listener.
 * @param ctx - Host context that carries the Connection and, optionally, the Web server.
 * @returns true when the automatic owner binding and bootstrap may apply.
 */
export function isLoopbackOnlyHost(ctx: Context): boolean {
  if (ctx.connection.allowsRemoteAuthorities) return false
  const carrier = ctx.get('webServer')
  return carrier === undefined || isLoopbackHost(carrier.host)
}

/**
 * Name for the provisioned owner: the desktop user's login name, or `Owner` when the platform reports none.
 * @param read - operating system user lookup; throws when the account database has no entry for the process user.
 * @returns the display name.
 */
export function desktopUserName(read: () => { username: string } = userInfo): string {
  try {
    return read().username.trim() || 'Owner'
  } catch {
    // userInfo throws SystemError when the process uid has no account entry (an anonymous container uid); the fallback name applies.
    return 'Owner'
  }
}

/**
 * Provision the local owner member of the selected Space when it has no human owner.
 * Callers gate this on {@link isLoopbackOnlyHost} and `config.enabled`; the registry re-checks ownership inside its write queue.
 * @param registry - Space ledger.
 * @param config - owner binding settings; a pinned `principalId` disables provisioning.
 * @param displayName - name of the new owner principal.
 * @returns the provisioned principal id, or undefined when nothing was provisioned.
 */
export async function bootstrapLocalOwner(
  registry: SpaceRegistry, config: LocalOwnerConfig, displayName: string,
): Promise<string | undefined> {
  if (!config.bootstrap || config.principalId !== undefined) return undefined
  const spaceId = selectLocalOwnerSpace(registry, config)
  if (spaceId === undefined) return undefined
  return (await registry.provisionLocalOwner(spaceId, displayName))?.principalId
}

/**
 * Whether a Peer is an unrestricted owner Peer of the Host that runs the binding.
 * Peers scoped by an explicit sign-in are restricted and are never owner-bound.
 * @param peer - the actual Peer from the Host invocation.
 * @param isOwnHost - true when the Peer belongs to the Host Context that owns the binding.
 * @returns whether the automatic binding may apply to this Peer.
 */
export function isLocalOwnerPeer(peer: PeerScope, isOwnHost: boolean): boolean {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- other packages merge non-owner kinds into PrincipalMap.
  return isOwnHost && !peer.signal.aborted && peer.principal.kind === 'owner' && peerUnaryRestriction(peer) === undefined
}
