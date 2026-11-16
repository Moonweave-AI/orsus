/** Resolution of the local Host owner as the verified Space owner member. */

import { brandString } from '@moonweaveai/dsh-brand'
import type { PeerScope } from '@moonweaveai/dsh-client-connection'
import type SpaceRegistry from '@moonweaveai/dsh-space'
import { peerUnaryRestriction } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type { VerifiedSpaceMember } from './index.ts'

/** Deployment settings of the automatic local-owner binding. */
export interface LocalOwnerConfig {
  /** Bind the local Host owner to the Space owner member without a sign-in. Remote-capable Hosts never bind. */
  enabled: boolean
  /** Space the owner binds to; absent selects the only active Space and binds nothing when there are several. */
  spaceId?: string
  /** Owner member the binding names; absent selects the only active human owner member of the Space. */
  principalId?: string
}

/** Plugin settings as written in cordis.yml. */
export interface Config {
  /** Automatic local-owner binding. */
  localOwner: LocalOwnerConfig
}

/** Settings as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export interface ConfigInput {
  /** Automatic local-owner binding; absent fields take the defaults of {@link LocalOwnerConfig}. */
  readonly localOwner?: Partial<LocalOwnerConfig>
}

/** Loader config. Cross-field rules run in {@link resolveConfig}. */
export const Config: z<ConfigInput, Config> = z.object({
  localOwner: z.object({
    enabled: z.boolean().default(true),
    spaceId: z.string().min(1),
    principalId: z.string().min(1),
  }).default({}),
})

/**
 * Apply defaults and the cross-field rule that a pinned owner member needs a pinned Space.
 * @param input - settings as written in cordis.yml, or undefined when the plugin loads without any.
 * @returns the validated settings.
 * @throws TypeError - when `localOwner.principalId` is set without `localOwner.spaceId`.
 */
export function resolveConfig(input?: ConfigInput): Config {
  const config = Config(input)
  if (config.localOwner.principalId !== undefined && config.localOwner.spaceId === undefined) {
    throw new TypeError('localOwner.principalId requires localOwner.spaceId')
  }
  return config
}

/**
 * Find the unique human owner member of the selected Space.
 * @param registry - Space ledger read at call time, so removed or archived state ends the binding at once.
 * @param config - owner binding settings.
 * @returns the owner identity, or undefined when no single Space or no single active human owner member is selected.
 */
export function resolveLocalOwner(registry: SpaceRegistry, config: LocalOwnerConfig): VerifiedSpaceMember | undefined {
  const spaces = config.spaceId === undefined
    ? registry.listSpaces()
    : registry.listSpaces().filter(space => space.id === config.spaceId)
  const active = spaces.filter(space => space.lifecycle === 'active' && !space.archived)
  const [space, ...surplusSpaces] = active
  if (space === undefined || surplusSpaces.length > 0) return undefined
  const spaceId = space.id
  const owners = registry.listMembers(spaceId).filter(member => member.role === 'owner'
    && member.status === 'active' && (config.principalId === undefined || member.principalId === config.principalId)
    && ['local-user', 'account'].includes(registry.getPrincipal(member.principalId)?.kind ?? ''))
  const [member, ...surplusOwners] = owners
  if (member === undefined || surplusOwners.length > 0) return undefined
  return Object.freeze<VerifiedSpaceMember>({
    kind: 'space-member',
    spaceId: brandString<VerifiedSpaceMember['spaceId']>(spaceId),
    principalId: brandString<VerifiedSpaceMember['principalId']>(member.principalId),
  })
}

/**
 * Whether a Peer is an unrestricted owner Peer of the Host that runs the binding.
 * Peers scoped by an explicit sign-in are restricted and are never owner-bound.
 * @param peer - the actual Peer from the Host invocation.
 * @param isOwnHost - true when the Peer belongs to the Host Context that owns the binding.
 * @returns whether the automatic binding may apply to this Peer.
 */
export function isLocalOwnerPeer(peer: PeerScope, isOwnHost: boolean): boolean {
  return isOwnHost && !peer.signal.aborted && peer.principal.kind === 'owner' && peerUnaryRestriction(peer) === undefined
}
