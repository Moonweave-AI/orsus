/**
 * Best-effort Coordination Hub synchronization for cross-device Spaces, members, and invitations.
 * Degrades gracefully when no Coordination Hub session is active or when offline.
 * @module @moonweaveai/orsus-experimental-space-peer-auth/hub-sync
 */

import type { Context } from '@moonweaveai/cordis'
import { accountOwnerPrincipalId, type AccountSpaceOwnerIdentity, type MemberRecord } from '@moonweaveai/orsus-space'

/** Coordination Hub session credentials exposed by `ctx.orsusAccount`. */
export interface CoordinationHubSession {
  readonly origin: string
  readonly hubToken: string
}

/** Optional Host account service surface for Coordination Hub access. */
export interface CoordinationAccountHost {
  getCoordinationSession?(): Promise<CoordinationHubSession | null>
}

interface HubSpaceMemberPayload {
  readonly userId: string
  readonly email?: string
  readonly name: string
  readonly handle?: string | null
  readonly avatarUrl?: string | null
  readonly providers?: readonly ('google' | 'github' | 'apple' | 'email')[]
  readonly role: MemberRecord['role']
}

interface HubSpacePayload {
  readonly id: string
  readonly title: string
  readonly ownerUserId: string
  readonly members: readonly HubSpaceMemberPayload[]
}

/** Result of accepting an invitation through the Coordination Hub. */
export interface HubAcceptedInvitation {
  readonly spaceId: string
  readonly spaceTitle: string
  readonly role: MemberRecord['role']
}

/** Result of looking up an invitation through the Coordination Hub. */
export interface HubInvitationPreview {
  readonly spaceId: string
  readonly spaceTitle: string
  readonly email?: string
  readonly role: MemberRecord['role']
  readonly inviteToken: string
}

const HUB_FETCH_TIMEOUT_MS = 5_000
const VALID_ROLES = new Set<MemberRecord['role']>(['owner', 'admin', 'member', 'guest'])
const VALID_PROVIDERS = new Set<'google' | 'github' | 'apple' | 'email'>(['google', 'github', 'apple', 'email'])

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/u, '')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRole(value: unknown): MemberRecord['role'] {
  return typeof value === 'string' && VALID_ROLES.has(value as MemberRecord['role'])
    ? (value as MemberRecord['role'])
    : 'member'
}

function parseProviders(value: unknown): readonly ('google' | 'github' | 'apple' | 'email')[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is 'google' | 'github' | 'apple' | 'email' =>
    typeof item === 'string' && VALID_PROVIDERS.has(item as 'google' | 'github' | 'apple' | 'email'),
  )
}

function parseHubSpaces(raw: unknown): HubSpacePayload[] {
  if (!Array.isArray(raw)) return []
  const out: HubSpacePayload[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const id = typeof item['id'] === 'string' ? item['id'].trim() : ''
    const title = typeof item['title'] === 'string' ? item['title'].trim() : ''
    const ownerUserId = typeof item['ownerUserId'] === 'string' ? item['ownerUserId'].trim() : ''
    if (id === '' || title === '' || ownerUserId === '') continue
    const rawMembers = Array.isArray(item['members']) ? item['members'] : []
    const members: HubSpaceMemberPayload[] = []
    for (const member of rawMembers) {
      if (!isRecord(member)) continue
      const userId = typeof member['userId'] === 'string' ? member['userId'].trim() : ''
      const name = typeof member['name'] === 'string' ? member['name'].trim() : ''
      if (userId === '') continue
      const email = typeof member['email'] === 'string' && member['email'].trim() !== '' ? member['email'].trim() : undefined
      const handle = typeof member['handle'] === 'string' && member['handle'].trim() !== '' ? member['handle'].trim() : null
      const avatarUrl = typeof member['avatarUrl'] === 'string' && member['avatarUrl'].trim() !== '' ? member['avatarUrl'].trim() : null
      members.push({
        userId,
        name: name || email || 'Member',
        ...(email === undefined ? {} : { email }),
        handle,
        avatarUrl,
        providers: parseProviders(member['providers']),
        role: parseRole(member['role']),
      })
    }
    out.push({ id, title, ownerUserId, members })
  }
  return out
}

async function readHubSession(account: CoordinationAccountHost | undefined): Promise<CoordinationHubSession | null> {
  if (account?.getCoordinationSession === undefined) return null
  try {
    const session = await account.getCoordinationSession()
    if (session === null) return null
    const origin = normalizeOrigin(session.origin)
    const hubToken = session.hubToken.trim()
    if (origin === '' || hubToken === '') return null
    return { origin, hubToken }
  } catch {
    return null
  }
}

/**
 * Push locally owned Spaces and pull cross-device Spaces, members, and claimed invitations from the active Coordination Hub.
 * Returns `false` and makes no destructive changes when offline or when no Hub session is available.
 * @param ctx - Host context with `spaceRegistry`.
 * @param account - optional account service exposing `getCoordinationSession`.
 * @param identity - active verified account identity.
 * @param fetchImpl - injectable fetch implementation (defaults to `globalThis.fetch`).
 * @returns true when the Hub sync completed successfully.
 */
export async function syncWithCoordinationHub(
  ctx: Context,
  account: CoordinationAccountHost | undefined,
  identity: AccountSpaceOwnerIdentity,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<boolean> {
  const session = await readHubSession(account)
  if (session === null) return false
  const principalId = accountOwnerPrincipalId(identity.userId)
  const ownedSpaces = ctx.spaceRegistry.listSpaces()
    .filter(space => !space.deleted && !space.archived && space.lifecycle === 'active')
    .filter(space => ctx.spaceRegistry.listMembers(space.id)
      .some(member => member.principalId === principalId && (member.role === 'owner' || member.role === 'admin')))
    .map(space => ({ id: space.id, title: space.title }))

  try {
    const response = await fetchImpl(`${session.origin}/spaces/sync`, {
      method: 'POST',
      headers: {
        'authorization': `Bearer ${session.hubToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        profile: {
          name: identity.name,
          ...(identity.handle ? { handle: identity.handle } : {}),
          ...(identity.avatarUrl ? { avatarUrl: hubPicture(identity.avatarUrl, identity.name) } : {}),
          ...(identity.providers ? { providers: identity.providers } : {}),
        },
        spaces: ownedSpaces,
      }),
      signal: AbortSignal.timeout(HUB_FETCH_TIMEOUT_MS),
    })
    if (!response.ok) return false
    const payload: unknown = await response.json()
    if (!isRecord(payload)) return false
    const spaces = parseHubSpaces(payload['spaces'])
    for (const remoteSpace of spaces) {
      await ctx.spaceRegistry.syncHubSpace(remoteSpace)
    }
    return true
  } catch {
    return false
  }
}

/**
 * Publish a Space invitation to the active Coordination Hub (`POST /spaces/:id/invitations`).
 * Degrades gracefully offline and returns `null` when unavailable.
 * @param account - optional account service exposing `getCoordinationSession`.
 * @param spaceId - Space id to invite into.
 * @param input - invitation email, role, and Space title.
 * @param fetchImpl - injectable fetch implementation (defaults to `globalThis.fetch`).
 * @returns the Hub-issued invitation token when published, or null when offline/unavailable.
 */
export async function publishInvitationToHub(
  account: CoordinationAccountHost | undefined,
  spaceId: string,
  input: { readonly email?: string | undefined; readonly role: MemberRecord['role']; readonly spaceTitle?: string | undefined },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string | null> {
  const session = await readHubSession(account)
  if (session === null) return null
  try {
    const response = await fetchImpl(`${session.origin}/spaces/${encodeURIComponent(spaceId)}/invitations`, {
      method: 'POST',
      headers: {
        'authorization': `Bearer ${session.hubToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        ...(input.email ? { email: input.email } : {}),
        role: input.role,
        ...(input.spaceTitle ? { spaceTitle: input.spaceTitle } : {}),
      }),
      signal: AbortSignal.timeout(HUB_FETCH_TIMEOUT_MS),
    })
    if (!response.ok) return null
    const payload: unknown = await response.json()
    if (!isRecord(payload) || !isRecord(payload['invitation'])) return null
    const token = payload['invitation']['token']
    return typeof token === 'string' && token.trim() !== '' ? token.trim() : null
  } catch {
    return null
  }
}

/**
 * Look up a cross-device invitation preview on the active Coordination Hub (`GET /invitations/:token`).
 * @param account - optional account service exposing `getCoordinationSession`.
 * @param token - raw invitation token.
 * @param fetchImpl - injectable fetch implementation (defaults to `globalThis.fetch`).
 * @returns invitation preview or null when unavailable or not found.
 */
export async function lookupInvitationOnHub(
  account: CoordinationAccountHost | undefined,
  token: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<HubInvitationPreview | null> {
  const session = await readHubSession(account)
  if (session === null) return null
  try {
    const response = await fetchImpl(`${session.origin}/invitations/${encodeURIComponent(token)}`, {
      method: 'GET',
      headers: { 'authorization': `Bearer ${session.hubToken}` },
      signal: AbortSignal.timeout(HUB_FETCH_TIMEOUT_MS),
    })
    if (!response.ok) return null
    const payload: unknown = await response.json()
    if (!isRecord(payload) || !isRecord(payload['invitation'])) return null
    const inv = payload['invitation']
    const spaceId = typeof inv['spaceId'] === 'string' ? inv['spaceId'].trim() : ''
    const spaceTitle = typeof inv['spaceTitle'] === 'string' ? inv['spaceTitle'].trim() : ''
    const inviteToken = typeof inv['token'] === 'string' ? inv['token'].trim() : token
    if (spaceId === '' || spaceTitle === '') return null
    const email = typeof inv['email'] === 'string' && inv['email'].trim() !== '' ? inv['email'].trim() : undefined
    return {
      spaceId,
      spaceTitle,
      ...(email === undefined ? {} : { email }),
      role: parseRole(inv['role']),
      inviteToken,
    }
  } catch {
    return null
  }
}

/**
 * Accept a cross-device invitation through the active Coordination Hub (`POST /invitations/:token/accept`).
 * @param account - optional account service exposing `getCoordinationSession`.
 * @param token - raw invitation token.
 * @param fetchImpl - injectable fetch implementation (defaults to `globalThis.fetch`).
 * @returns accepted Space metadata, or null when offline or rejected.
 */
export async function acceptInvitationOnHub(
  account: CoordinationAccountHost | undefined,
  token: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<HubAcceptedInvitation | null> {
  const session = await readHubSession(account)
  if (session === null) return null
  try {
    const response = await fetchImpl(`${session.origin}/invitations/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
      headers: {
        'authorization': `Bearer ${session.hubToken}`,
        'content-type': 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(HUB_FETCH_TIMEOUT_MS),
    })
    if (!response.ok) return null
    const payload: unknown = await response.json()
    if (!isRecord(payload)) return null
    const spaceId = typeof payload['spaceId'] === 'string' ? payload['spaceId'].trim() : ''
    const spaceTitle = typeof payload['spaceTitle'] === 'string' ? payload['spaceTitle'].trim() : 'Space'
    if (spaceId === '') return null
    return { spaceId, spaceTitle, role: parseRole(payload['role']) }
  } catch {
    return null
  }
}

/** Longest picture address the Hub keeps; it cuts longer ones, which would leave a broken image. */
const HUB_PICTURE_CHARS = 2_000

/**
 * Picture that other computers show for this person: their own when the Hub can keep it, otherwise their first letter.
 * @param address - picture chosen on this computer, as an address or an embedded image.
 * @param name - display name.
 * @returns an address the Hub keeps whole.
 */
export function hubPicture(address: string, name: string): string {
  if (address.length <= HUB_PICTURE_CHARS) return address
  const letter = Array.from(name.trim())[0]?.toLocaleUpperCase() ?? ''
  const drawing = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#7559D6"/>'
    + `<text x="48" y="49" fill="#fff" font-family="system-ui" font-size="40" font-weight="600" text-anchor="middle" dominant-baseline="central">&#${letter.codePointAt(0) ?? 32};</text></svg>`
  return `data:image/svg+xml,${encodeURIComponent(drawing)}`
}
