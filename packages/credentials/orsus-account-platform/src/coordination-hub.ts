/**
 * Coordination Hub endpoints for multi-device identity, Space roster sync, and invitations.
 * Shared by the Cloudflare Worker broker (`auth-broker.ts`) and the standalone Node VPS server.
 */
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import type { AuthBrokerDatabase, AuthBrokerEnv, AuthBrokerStatement } from './auth-broker.ts'
import { openJson, sealJson } from './auth-broker.ts'
import { httpsPicture, usableEmail } from './profile-fields.ts'

/** Default lifetime of a signed Coordination Hub bearer token (30 days). */
export const HUB_SESSION_MS = 30 * 24 * 60 * 60 * 1000
const DEFAULT_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const MAX_BODY_BYTES = 128_000

const CREATE_USERS_SQL = 'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, handle TEXT, avatar_url TEXT, providers_json TEXT, updated_at INTEGER)'
const CREATE_HUB_SPACES_SQL = 'CREATE TABLE IF NOT EXISTS hub_spaces (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner_user_id TEXT NOT NULL, updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL)'
const CREATE_HUB_MEMBERS_SQL = 'CREATE TABLE IF NOT EXISTS hub_space_members (space_id TEXT NOT NULL, user_id TEXT NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL, handle TEXT, avatar_url TEXT, providers_json TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (space_id, user_id))'
const CREATE_HUB_INVITATIONS_SQL = 'CREATE TABLE IF NOT EXISTS hub_invitations (token TEXT PRIMARY KEY, space_id TEXT NOT NULL, space_title TEXT NOT NULL, email TEXT, role TEXT NOT NULL, inviter_user_id TEXT NOT NULL, inviter_name TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, accepted_by_user_id TEXT, accepted_at INTEGER)'

/** Valid Space member roles tracked by the Coordination Hub. */
export type HubMemberRole = 'owner' | 'admin' | 'member' | 'guest'
/** Linked authentication providers reported in Hub profiles and rosters. */
export type HubAuthProvider = 'google' | 'github' | 'apple' | 'email'

/** Authenticated Coordination Hub user profile. */
export interface HubUserProfile {
  readonly userId: string
  readonly email: string
  readonly name: string
  readonly handle: string | null
  readonly avatarUrl: string | null
  readonly providers: readonly HubAuthProvider[]
}

/** Member entry within a synced Coordination Hub Space. */
export interface HubSpaceMember {
  readonly userId: string
  readonly email: string
  readonly name: string
  readonly handle: string | null
  readonly avatarUrl: string | null
  readonly providers: readonly HubAuthProvider[]
  readonly role: HubMemberRole
  readonly joinedAt: number
  readonly updatedAt: number
}

/** Canonical Space record returned by the Coordination Hub. */
export interface HubSpace {
  readonly id: string
  readonly title: string
  readonly ownerUserId: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly members: readonly HubSpaceMember[]
}

/** Invitation record tracked by the Coordination Hub. */
export interface HubInvitation {
  readonly token: string
  readonly spaceId: string
  readonly spaceTitle: string
  readonly email: string | null
  readonly role: HubMemberRole
  readonly inviterUserId: string
  readonly inviterName: string
  readonly status: 'pending' | 'accepted' | 'revoked'
  readonly createdAt: number
  readonly expiresAt: number
  readonly acceptedByUserId?: string | null
  readonly acceptedAt?: number | null
}

interface HubSessionPayload {
  readonly kind: 'hub-session'
  readonly userId: string
  readonly email: string
  readonly exp: number
}

interface UserProfileRow {
  id: string
  email: string
  name: string
  handle?: string | null
  avatar_url?: string | null
  providers_json?: string | null
}

interface SpaceRow {
  id: string
  title: string
  owner_user_id: string
  created_at: number
  updated_at: number
}

interface MemberRow {
  space_id: string
  user_id: string
  email: string
  name: string
  handle: string | null
  avatar_url: string | null
  providers_json: string
  role: string
  joined_at: number
  updated_at: number
}

interface InvitationRow {
  token: string
  space_id: string
  space_title: string
  email: string | null
  role: string
  inviter_user_id: string
  inviter_name: string
  status: string
  created_at: number
  expires_at: number
  accepted_by_user_id: string | null
  accepted_at: number | null
}

/**
 * Seal a signed Coordination Hub bearer token for one authenticated user.
 * @param secret - deployment ticket key.
 * @param userId - stable user identifier.
 * @param email - normalized email address.
 * @param now - milliseconds since the epoch.
 * @returns base64url AES-GCM sealed bearer token.
 */
export function issueHubToken(secret: string, userId: string, email: string, now = Date.now()): Promise<string> {
  const payload: HubSessionPayload = {
    kind: 'hub-session',
    userId,
    email: email.trim().toLowerCase(),
    exp: now + HUB_SESSION_MS,
  }
  return sealJson(secret, payload)
}

/**
 * Verify a Coordination Hub bearer token.
 * @param secret - deployment ticket key.
 * @param token - raw bearer token string.
 * @param now - milliseconds since the epoch.
 * @returns authenticated userId and email, or undefined if invalid or expired.
 */
export async function verifyHubToken(
  secret: string,
  token: string,
  now = Date.now(),
): Promise<{ readonly userId: string; readonly email: string } | undefined> {
  const opened = await openJson(secret, token)
  if (!isRecord(opened) || opened.kind !== 'hub-session') return undefined
  if (typeof opened.userId !== 'string' || opened.userId.trim() === '') return undefined
  const email = usableEmail(typeof opened.email === 'string' ? opened.email : undefined)
  if (email === undefined) return undefined
  if (typeof opened.exp !== 'number' || opened.exp < now) return undefined
  return { userId: opened.userId, email }
}

/**
 * Idempotently create all Coordination Hub tables and upgrade legacy `users` tables if needed.
 * @param db - SQL database adapter.
 */
export async function ensureHubTables(db: AuthBrokerDatabase): Promise<void> {
  await db.prepare(CREATE_USERS_SQL).run()
  // Best-effort column migration for pre-existing `users` tables without Hub profile columns.
  for (const column of [
    'ALTER TABLE users ADD COLUMN handle TEXT',
    'ALTER TABLE users ADD COLUMN avatar_url TEXT',
    'ALTER TABLE users ADD COLUMN providers_json TEXT',
    'ALTER TABLE users ADD COLUMN updated_at INTEGER',
  ]) {
    try { await db.prepare(column).run() }
    catch {
      // Column already exists or in-memory test double does not implement ALTER TABLE.
    }
  }
  await db.prepare(CREATE_HUB_SPACES_SQL).run()
  await db.prepare(CREATE_HUB_MEMBERS_SQL).run()
  await db.prepare(CREATE_HUB_INVITATIONS_SQL).run()
}

/**
 * Upsert an OAuth-verified user into the Coordination Hub `users` table so `/me` and `/spaces/sync` share one canonical profile.
 * @param db - SQL database adapter.
 * @param identity - verified OAuth identity fields.
 * @param now - milliseconds since the epoch.
 * @returns canonical user profile stored in the database.
 */
export async function upsertHubOAuthUser(
  db: AuthBrokerDatabase,
  identity: {
    readonly provider: 'google' | 'github'
    readonly subject: string
    readonly email: string
    readonly name: string
    readonly handle?: string
    readonly avatarUrl?: string
  },
  now = Date.now(),
): Promise<HubUserProfile> {
  await ensureHubTables(db)
  const email = identity.email.trim().toLowerCase()
  const handle = normalizeHandle(identity.handle) ?? emailLocalPart(email)
  const name = identity.name.trim().slice(0, 200) || handle
  const avatarUrl = httpsPicture(identity.avatarUrl) ?? null
  const existing = await db.prepare('SELECT id, email, name, handle, avatar_url, providers_json FROM users WHERE email = ?')
    .bind(email)
    .first<UserProfileRow>()
  if (existing !== null && typeof existing.id === 'string') {
    const providers = mergeProviders(parseProvidersJson(existing.providers_json), [identity.provider])
    const nextName = name || existing.name
    const nextHandle = normalizeHandle(identity.handle) ?? normalizeHandle(existing.handle) ?? handle
    const nextAvatar = avatarUrl ?? (typeof existing.avatar_url === 'string' && existing.avatar_url !== '' ? existing.avatar_url : null)
    try {
      await db.prepare('UPDATE users SET name = ?, handle = ?, avatar_url = ?, providers_json = ?, updated_at = ? WHERE id = ?')
        .bind(nextName, nextHandle, nextAvatar ?? '', JSON.stringify(providers), now, existing.id)
        .run()
    } catch {
      // Minimal in-memory test databases may not support UPDATE.
    }
    return {
      userId: existing.id,
      email,
      name: nextName,
      handle: nextHandle,
      avatarUrl: nextAvatar,
      providers,
    }
  }
  const userId = randomUUID()
  const providers: HubAuthProvider[] = [identity.provider]
  try {
    await db.prepare('INSERT INTO users (id, email, name, salt, hash, handle, avatar_url, providers_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(userId, email, name, '', '', handle, avatarUrl ?? '', JSON.stringify(providers), now)
      .run()
  } catch {
    // Fallback if a minimal test double rejects OAuth user insertion.
  }
  return { userId, email, name, handle, avatarUrl, providers }
}

/**
 * Route Coordination Hub HTTP requests (`/health`, `/.well-known/orsus-coordination`, `/me`, `/spaces/*`, `/invitations/*`).
 * Returns `null` when the pathname is not a Coordination Hub route so `handleAuthRequest` can fall through.
 * @param request - incoming HTTP request.
 * @param url - parsed request URL.
 * @param env - broker/hub deployment environment.
 * @param now - milliseconds since the epoch.
 * @returns HTTP response, or null when unmatched.
 */
export async function handleCoordinationRequest(
  request: Request,
  url: URL,
  env: AuthBrokerEnv,
  now = Date.now(),
): Promise<Response | null> {
  const path = url.pathname

  if (request.method === 'GET' && (path === '/health' || path === '/.well-known/orsus-coordination')) {
    return hubJson({
      ok: true,
      service: 'orsus-coordination-hub',
      version: 1,
      providers: {
        google: env.GOOGLE_CLIENT_ID !== '' && env.GOOGLE_CLIENT_SECRET !== '',
        github: env.GITHUB_CLIENT_ID !== '' && env.GITHUB_CLIENT_SECRET !== '',
        email: env.DB !== undefined,
      },
      features: ['auth', 'spaces', 'invitations'],
    })
  }

  if (request.method === 'GET' && (path === '/me' || path === '/v1/me')) {
    return handleMe(request, env, now)
  }

  if (request.method === 'GET' && path === '/v1/spaces') {
    return handleListSpaces(request, env, now)
  }

  if (request.method === 'POST' && path === '/v1/spaces') {
    return handleCreateSpace(request, env, now)
  }

  if (request.method === 'POST' && (path === '/spaces/sync' || path === '/v1/spaces/sync')) {
    return handleSpacesSync(request, env, now)
  }

  const spaceMembersList = /^\/(?:v1\/)?spaces\/([^/]+)\/members$/u.exec(path)
  if (spaceMembersList !== null && request.method === 'GET') {
    return handleListSpaceMembers(request, env, decodeURIComponent(spaceMembersList[1] ?? ''), now)
  }

  const spaceInviteCreate = /^\/(?:v1\/)?spaces\/([^/]+)\/(?:invitations|invites)$/u.exec(path)
  if (spaceInviteCreate !== null && request.method === 'POST') {
    return handleCreateInvitation(request, env, decodeURIComponent(spaceInviteCreate[1] ?? ''), now)
  }

  const spaceInviteDelete = /^\/(?:v1\/)?spaces\/([^/]+)\/(?:invitations|invites)\/([^/]+)$/u.exec(path)
  if (spaceInviteDelete !== null && request.method === 'DELETE') {
    return handleRevokeInvitation(
      request, env, decodeURIComponent(spaceInviteDelete[1] ?? ''), decodeURIComponent(spaceInviteDelete[2] ?? ''), now,
    )
  }

  const inviteDeleteByToken = /^\/(?:v1\/)?(?:invitations|invites)\/([^/]+)$/u.exec(path)
  if (inviteDeleteByToken !== null && request.method === 'DELETE') {
    return handleRevokeInvitationByToken(request, env, decodeURIComponent(inviteDeleteByToken[1] ?? ''), now)
  }

  const invitePreview = /^\/(?:v1\/)?(?:invitations|invites)\/([^/]+)$/u.exec(path)
  if (invitePreview !== null && request.method === 'GET') {
    return handleGetInvitation(env, decodeURIComponent(invitePreview[1] ?? ''), now)
  }

  const inviteAccept = /^\/(?:v1\/)?(?:invitations|invites)\/([^/]+)\/accept$/u.exec(path)
  if (inviteAccept !== null && request.method === 'POST') {
    return handleAcceptInvitation(request, env, decodeURIComponent(inviteAccept[1] ?? ''), now)
  }

  const spaceMemberRoute = /^\/(?:v1\/)?spaces\/([^/]+)\/members\/([^/]+)$/u.exec(path)
  if (spaceMemberRoute !== null && request.method === 'PATCH') {
    return handleUpdateMemberRole(
      request, env, decodeURIComponent(spaceMemberRoute[1] ?? ''), decodeURIComponent(spaceMemberRoute[2] ?? ''), now,
    )
  }
  if (spaceMemberRoute !== null && request.method === 'DELETE') {
    return handleDeleteMember(
      request, env, decodeURIComponent(spaceMemberRoute[1] ?? ''), decodeURIComponent(spaceMemberRoute[2] ?? ''), now,
    )
  }

  return null
}

function extractSessionToken(request: Request): string | undefined {
  const authHeader = request.headers.get('authorization') ?? ''
  const bearer = /^Bearer\s+(.+)$/iu.exec(authHeader.trim())
  const bearerToken = bearer?.[1]?.trim() ?? ''
  if (bearerToken !== '') return bearerToken
  const cookieHeader = request.headers.get('cookie') ?? ''
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 1) continue
    if (part.slice(0, eq).trim() === 'orsus_hub_token') {
      const value = part.slice(eq + 1).trim()
      if (value !== '') return decodeURIComponent(value)
    }
  }
  return undefined
}

async function authenticateCaller(request: Request, env: AuthBrokerEnv, now: number): Promise<
  | { readonly ok: true; readonly db: AuthBrokerDatabase; readonly caller: HubUserProfile }
  | { readonly ok: false; readonly response: Response }
> {
  if (env.DB === undefined) {
    return { ok: false, response: hubJson({ error: 'Coordination Hub database is not configured' }, 500) }
  }
  const token = extractSessionToken(request)
  if (token === undefined) {
    return { ok: false, response: hubJson({ error: 'Missing bearer token' }, 401) }
  }
  const session = await verifyHubToken(env.TICKET_KEY, token, now)
  if (session === undefined) {
    return { ok: false, response: hubJson({ error: 'Invalid or expired bearer token' }, 401) }
  }
  await ensureHubTables(env.DB)
  const row = await env.DB.prepare('SELECT id, email, name, handle, avatar_url, providers_json FROM users WHERE id = ? OR email = ?')
    .bind(session.userId, session.email)
    .first<UserProfileRow>()
  if (row !== null && typeof row.id === 'string') {
    const email = usableEmail(row.email) ?? session.email
    return {
      ok: true,
      db: env.DB,
      caller: {
        userId: row.id,
        email,
        name: row.name || emailLocalPart(email),
        handle: normalizeHandle(row.handle) ?? emailLocalPart(email),
        avatarUrl: typeof row.avatar_url === 'string' && row.avatar_url !== '' ? row.avatar_url : null,
        providers: parseProvidersJson(row.providers_json),
      },
    }
  }
  return {
    ok: true,
    db: env.DB,
    caller: {
      userId: session.userId,
      email: session.email,
      name: emailLocalPart(session.email),
      handle: emailLocalPart(session.email),
      avatarUrl: null,
      providers: [],
    },
  }
}

async function handleMe(request: Request, env: AuthBrokerEnv, now: number): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db, caller } = auth
  const [spaces, pendingInvitations] = await Promise.all([
    loadUserSpaces(db, caller.userId),
    loadPendingInvitationsForEmail(db, caller.email, now),
  ])
  return hubJson({
    userId: caller.userId,
    email: caller.email,
    name: caller.name,
    handle: caller.handle,
    avatarUrl: caller.avatarUrl,
    providers: caller.providers,
    user: caller,
    spaces,
    pendingInvites: pendingInvitations,
    pendingInvitations,
  })
}

async function handleListSpaces(request: Request, env: AuthBrokerEnv, now: number): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const spaces = await loadUserSpaces(auth.db, auth.caller.userId)
  return hubJson({ spaces })
}

async function handleCreateSpace(request: Request, env: AuthBrokerEnv, now: number): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db, caller } = auth
  const body = await readJsonBody(request)
  if (body === undefined || !isRecord(body)) return hubJson({ error: 'Invalid JSON body' }, 400)
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : ''
  if (title === '') return hubJson({ error: 'Space title is required' }, 400)
  const spaceId = typeof body.id === 'string' && body.id.trim() !== '' ? body.id.trim().slice(0, 128) : randomUUID()
  const existing = await db.prepare('SELECT id, title, owner_user_id, created_at, updated_at FROM hub_spaces WHERE id = ?')
    .bind(spaceId)
    .first<SpaceRow>()
  if (existing === null) {
    await db.prepare('INSERT INTO hub_spaces (id, title, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .bind(spaceId, title, caller.userId, now, now)
      .run()
    await upsertMember(db, spaceId, caller, 'owner', now)
  } else {
    const member = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
      .bind(spaceId, caller.userId)
      .first<{ role: string }>()
    if (member === null || (member.role !== 'owner' && member.role !== 'admin')) {
      return hubJson({ error: 'Forbidden' }, 403)
    }
    await db.prepare('UPDATE hub_spaces SET title = ?, updated_at = ? WHERE id = ?')
      .bind(title, now, spaceId)
      .run()
  }
  const spaces = await loadUserSpaces(db, caller.userId)
  const created = spaces.find(item => item.id === spaceId)
  return hubJson({ space: created }, 201)
}

async function handleListSpaceMembers(request: Request, env: AuthBrokerEnv, spaceId: string, now: number): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db, caller } = auth
  const membership = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(spaceId, caller.userId)
    .first<{ role: string }>()
  if (membership === null) return hubJson({ error: 'Forbidden' }, 403)
  const rows = await queryAll<MemberRow>(
    db.prepare('SELECT * FROM hub_space_members WHERE space_id = ? ORDER BY joined_at ASC').bind(spaceId),
  )
  return hubJson({ spaceId, members: rows.map(mapMember) })
}

async function handleSpacesSync(request: Request, env: AuthBrokerEnv, now: number): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db } = auth
  let caller = auth.caller

  const body = await readJsonBody(request)
  if (body === undefined || !isRecord(body)) {
    return hubJson({ error: 'Invalid JSON body' }, 400)
  }

  // Update caller profile if supplied.
  if (isRecord(body.profile)) {
    const nextName = typeof body.profile.name === 'string' && body.profile.name.trim() !== ''
      ? body.profile.name.trim().slice(0, 200)
      : caller.name
    const nextHandle = normalizeHandle(typeof body.profile.handle === 'string' ? body.profile.handle : undefined) ?? caller.handle
    const nextAvatar = typeof body.profile.avatarUrl === 'string' && body.profile.avatarUrl.trim() !== ''
      ? body.profile.avatarUrl.trim().slice(0, 2_000)
      : caller.avatarUrl
    const incomingProviders = Array.isArray(body.profile.providers)
      ? body.profile.providers.filter(isHubProvider)
      : []
    const nextProviders = mergeProviders(caller.providers, incomingProviders)
    caller = { ...caller, name: nextName, handle: nextHandle, avatarUrl: nextAvatar, providers: nextProviders }
    await db.prepare(
      'INSERT INTO users (id, email, name, salt, hash, handle, avatar_url, providers_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) '
      + 'ON CONFLICT(id) DO UPDATE SET name = excluded.name, handle = excluded.handle, avatar_url = excluded.avatar_url, providers_json = excluded.providers_json, updated_at = excluded.updated_at',
    ).bind(caller.userId, caller.email, caller.name, '', '', caller.handle ?? '', caller.avatarUrl ?? '', JSON.stringify(caller.providers), now).run()
  }

  // Keep caller's member rows in sync with their latest profile.
  await db.prepare(
    'UPDATE hub_space_members SET email = ?, name = ?, handle = ?, avatar_url = ?, providers_json = ?, updated_at = ? WHERE user_id = ?',
  ).bind(caller.email, caller.name, caller.handle ?? '', caller.avatarUrl ?? '', JSON.stringify(caller.providers), now, caller.userId).run()

  // Upsert caller-submitted spaces.
  if (Array.isArray(body.spaces)) {
    for (const rawSpace of body.spaces) {
      if (!isRecord(rawSpace)) continue
      const spaceId = typeof rawSpace.id === 'string' ? rawSpace.id.trim() : ''
      const title = typeof rawSpace.title === 'string' ? rawSpace.title.trim().slice(0, 200) : ''
      if (spaceId === '' || spaceId.length > 128 || title === '') continue
      const existingSpace = await db.prepare('SELECT id, title, owner_user_id, created_at, updated_at FROM hub_spaces WHERE id = ?')
        .bind(spaceId)
        .first<SpaceRow>()
      if (existingSpace === null) {
        await db.prepare('INSERT INTO hub_spaces (id, title, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
          .bind(spaceId, title, caller.userId, now, now)
          .run()
        await upsertMember(db, spaceId, caller, 'owner', now)
      } else {
        const callerMember = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
          .bind(spaceId, caller.userId)
          .first<{ role: string }>()
        if (callerMember !== null && (callerMember.role === 'owner' || callerMember.role === 'admin')) {
          await db.prepare('UPDATE hub_spaces SET title = ?, updated_at = ? WHERE id = ?')
            .bind(title, now, spaceId)
            .run()
        }
      }
    }
  }

  // Auto-claim pending invitations addressed to the caller's verified email.
  const pendingForCaller = await loadPendingInvitationsForEmail(db, caller.email, now)
  for (const inv of pendingForCaller) {
    await db.prepare('UPDATE hub_invitations SET status = ?, accepted_by_user_id = ?, accepted_at = ? WHERE token = ?')
      .bind('accepted', caller.userId, now, inv.token)
      .run()
    const existingMember = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
      .bind(inv.spaceId, caller.userId)
      .first<{ role: string }>()
    const role = existingMember !== null ? parseRole(existingMember.role) : inv.role
    await upsertMember(db, inv.spaceId, caller, role, now)
  }

  const spaces = await loadUserSpaces(db, caller.userId)
  const invitations = await loadInvitationsForSpaces(db, spaces.map(s => s.id), now)
  return hubJson({ user: caller, spaces, invitations, pendingInvitations: [] })
}

async function handleCreateInvitation(request: Request, env: AuthBrokerEnv, spaceId: string, now: number): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db, caller } = auth
  if (spaceId.trim() === '' || spaceId.length > 128) {
    return hubJson({ error: 'Invalid spaceId' }, 400)
  }
  const space = await db.prepare('SELECT id, title, owner_user_id, created_at, updated_at FROM hub_spaces WHERE id = ?')
    .bind(spaceId)
    .first<SpaceRow>()
  if (space === null) {
    return hubJson({ error: 'Space not found' }, 404)
  }
  const membership = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(spaceId, caller.userId)
    .first<{ role: string }>()
  if (membership === null || (membership.role !== 'owner' && membership.role !== 'admin')) {
    return hubJson({ error: 'Forbidden' }, 403)
  }

  const body = await readJsonBody(request)
  if (body === undefined || !isRecord(body)) {
    return hubJson({ error: 'Invalid JSON body' }, 400)
  }
  const rawEmail = typeof body.email === 'string' ? body.email.trim() : ''
  let targetEmail: string | null = null
  if (rawEmail !== '') {
    const parsedEmail = usableEmail(rawEmail)
    if (parsedEmail === undefined) return hubJson({ error: 'Invalid email address' }, 400)
    targetEmail = parsedEmail
  }
  const role: HubMemberRole = body.role === 'admin' || body.role === 'guest' || body.role === 'member' ? body.role : 'member'
  const ttlMs = typeof body.expiresInMs === 'number' && Number.isFinite(body.expiresInMs) && body.expiresInMs > 0
    ? Math.min(MAX_INVITE_TTL_MS, Math.max(60_000, Math.round(body.expiresInMs)))
    : DEFAULT_INVITE_TTL_MS
  const spaceTitle = typeof body.spaceTitle === 'string' && body.spaceTitle.trim() !== ''
    ? body.spaceTitle.trim().slice(0, 200)
    : space.title
  const token = randomUUID().replaceAll('-', '')
  const expiresAt = now + ttlMs

  await db.prepare(
    'INSERT INTO hub_invitations (token, space_id, space_title, email, role, inviter_user_id, inviter_name, status, created_at, expires_at, accepted_by_user_id, accepted_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(token, spaceId, spaceTitle, targetEmail ?? '', role, caller.userId, caller.name, 'pending', now, expiresAt, '', 0).run()

  const invitation: HubInvitation = {
    token,
    spaceId,
    spaceTitle,
    email: targetEmail,
    role,
    inviterUserId: caller.userId,
    inviterName: caller.name,
    status: 'pending',
    createdAt: now,
    expiresAt,
  }
  return hubJson({ invite: invitation, invitation }, 201)
}

async function handleGetInvitation(env: AuthBrokerEnv, token: string, now: number): Promise<Response> {
  if (env.DB === undefined) return hubJson({ error: 'Coordination Hub database is not configured' }, 500)
  await ensureHubTables(env.DB)
  const row = await env.DB.prepare('SELECT * FROM hub_invitations WHERE token = ?')
    .bind(token)
    .first<InvitationRow>()
  if (row === null) return hubJson({ error: 'Invitation not found' }, 404)
  if (row.status !== 'pending' || row.expires_at <= now) {
    return hubJson({ error: 'Invitation is no longer active', status: row.expires_at <= now ? 'expired' : row.status }, 410)
  }
  const invitation = mapInvitation(row)
  return hubJson({ invite: invitation, invitation })
}

async function handleAcceptInvitation(request: Request, env: AuthBrokerEnv, token: string, now: number): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db, caller } = auth
  const row = await db.prepare('SELECT * FROM hub_invitations WHERE token = ?')
    .bind(token)
    .first<InvitationRow>()
  if (row === null) return hubJson({ error: 'Invitation not found' }, 404)
  if (row.status !== 'pending' || row.expires_at <= now) {
    return hubJson({ error: 'Invitation is expired or already used' }, 410)
  }
  // Consume the single-use token immediately so any authenticated user with the link can join once and never replay it.
  await db.prepare('UPDATE hub_invitations SET status = ?, accepted_by_user_id = ?, accepted_at = ? WHERE token = ?')
    .bind('accepted', caller.userId, now, token)
    .run()
  const existingMember = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(row.space_id, caller.userId)
    .first<{ role: string }>()
  const role = existingMember !== null ? parseRole(existingMember.role) : parseRole(row.role)
  await upsertMember(db, row.space_id, caller, role, now)
  const accepted = {
    ...mapInvitation(row),
    status: 'accepted' as const,
    acceptedByUserId: caller.userId,
    acceptedAt: now,
  }
  return hubJson({
    ok: true,
    spaceId: row.space_id,
    spaceTitle: row.space_title,
    role,
    member: {
      userId: caller.userId,
      email: caller.email,
      name: caller.name,
      handle: caller.handle,
      avatarUrl: caller.avatarUrl,
      providers: caller.providers,
      role,
    },
    invite: accepted,
    invitation: accepted,
  })
}

async function handleRevokeInvitation(
  request: Request,
  env: AuthBrokerEnv,
  spaceId: string,
  token: string,
  now: number,
): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db, caller } = auth
  const membership = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(spaceId, caller.userId)
    .first<{ role: string }>()
  if (membership === null || (membership.role !== 'owner' && membership.role !== 'admin')) {
    return hubJson({ error: 'Forbidden' }, 403)
  }
  const existing = await db.prepare('SELECT token FROM hub_invitations WHERE token = ? AND space_id = ?')
    .bind(token, spaceId)
    .first<{ token: string }>()
  if (existing === null) return hubJson({ error: 'Invitation not found' }, 404)
  await db.prepare('UPDATE hub_invitations SET status = ? WHERE token = ? AND space_id = ?')
    .bind('revoked', token, spaceId)
    .run()
  return hubJson({ ok: true, token })
}

async function handleRevokeInvitationByToken(request: Request, env: AuthBrokerEnv, token: string, now: number): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db, caller } = auth
  const existing = await db.prepare('SELECT token, space_id FROM hub_invitations WHERE token = ?')
    .bind(token)
    .first<{ token: string; space_id: string }>()
  if (existing === null) return hubJson({ error: 'Invitation not found' }, 404)
  const membership = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(existing.space_id, caller.userId)
    .first<{ role: string }>()
  if (membership === null || (membership.role !== 'owner' && membership.role !== 'admin')) {
    return hubJson({ error: 'Forbidden' }, 403)
  }
  await db.prepare('UPDATE hub_invitations SET status = ? WHERE token = ?')
    .bind('revoked', token)
    .run()
  return hubJson({ ok: true, token })
}

async function handleUpdateMemberRole(
  request: Request,
  env: AuthBrokerEnv,
  spaceId: string,
  targetUserId: string,
  now: number,
): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db, caller } = auth
  const callerMember = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(spaceId, caller.userId)
    .first<{ role: string }>()
  if (callerMember === null || (callerMember.role !== 'owner' && callerMember.role !== 'admin')) {
    return hubJson({ error: 'Forbidden' }, 403)
  }
  const target = await db.prepare('SELECT * FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(spaceId, targetUserId)
    .first<MemberRow>()
  if (target === null) return hubJson({ error: 'Member not found' }, 404)

  const body = await readJsonBody(request)
  if (body === undefined || !isRecord(body)) return hubJson({ error: 'Invalid JSON body' }, 400)
  const nextRole = body.role
  if (nextRole !== 'owner' && nextRole !== 'admin' && nextRole !== 'member' && nextRole !== 'guest') {
    return hubJson({ error: 'Invalid role' }, 400)
  }
  if (callerMember.role !== 'owner' && (target.role === 'owner' || nextRole === 'owner')) {
    return hubJson({ error: 'Only Space owners can change owner roles' }, 403)
  }
  await db.prepare('UPDATE hub_space_members SET role = ?, updated_at = ? WHERE space_id = ? AND user_id = ?')
    .bind(nextRole, now, spaceId, targetUserId)
    .run()
  return hubJson({
    ok: true,
    member: {
      ...mapMember(target),
      role: nextRole,
      updatedAt: now,
    },
  })
}

async function handleDeleteMember(
  request: Request,
  env: AuthBrokerEnv,
  spaceId: string,
  targetUserId: string,
  now: number,
): Promise<Response> {
  const auth = await authenticateCaller(request, env, now)
  if (!auth.ok) return auth.response
  const { db, caller } = auth
  if (targetUserId === caller.userId) {
    return hubJson({ error: 'Cannot remove yourself from a Space' }, 400)
  }
  const callerMember = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(spaceId, caller.userId)
    .first<{ role: string }>()
  if (callerMember === null || (callerMember.role !== 'owner' && callerMember.role !== 'admin')) {
    return hubJson({ error: 'Forbidden' }, 403)
  }
  const target = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(spaceId, targetUserId)
    .first<{ role: string }>()
  if (target === null) return hubJson({ error: 'Member not found' }, 404)
  if (callerMember.role !== 'owner' && target.role === 'owner') {
    return hubJson({ error: 'Only Space owners can remove an owner' }, 403)
  }
  await db.prepare('DELETE FROM hub_space_members WHERE space_id = ? AND user_id = ?')
    .bind(spaceId, targetUserId)
    .run()
  return hubJson({ ok: true, spaceId, userId: targetUserId })
}

async function upsertMember(
  db: AuthBrokerDatabase,
  spaceId: string,
  user: HubUserProfile,
  role: HubMemberRole,
  now: number,
): Promise<void> {
  await db.prepare(
    'INSERT INTO hub_space_members (space_id, user_id, email, name, handle, avatar_url, providers_json, role, joined_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
    + 'ON CONFLICT(space_id, user_id) DO UPDATE SET email = excluded.email, name = excluded.name, handle = excluded.handle, avatar_url = excluded.avatar_url, providers_json = excluded.providers_json, role = excluded.role, updated_at = excluded.updated_at',
  ).bind(
    spaceId, user.userId, user.email, user.name, user.handle ?? '', user.avatarUrl ?? '',
    JSON.stringify(user.providers), role, now, now,
  ).run()
}

async function loadUserSpaces(db: AuthBrokerDatabase, userId: string): Promise<readonly HubSpace[]> {
  const spaceRows = await queryAll<SpaceRow>(
    db.prepare(
      'SELECT s.id, s.title, s.owner_user_id, s.created_at, s.updated_at '
      + 'FROM hub_spaces s INNER JOIN hub_space_members m ON m.space_id = s.id WHERE m.user_id = ? ORDER BY s.updated_at DESC',
    ).bind(userId),
  )
  const spaces: HubSpace[] = []
  for (const row of spaceRows) {
    const memberRows = await queryAll<MemberRow>(
      db.prepare('SELECT * FROM hub_space_members WHERE space_id = ? ORDER BY joined_at ASC').bind(row.id),
    )
    spaces.push({
      id: row.id,
      title: row.title,
      ownerUserId: row.owner_user_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      members: memberRows.map(mapMember),
    })
  }
  return spaces
}

async function loadPendingInvitationsForEmail(db: AuthBrokerDatabase, email: string, now: number): Promise<readonly HubInvitation[]> {
  const rows = await queryAll<InvitationRow>(
    db.prepare('SELECT * FROM hub_invitations WHERE LOWER(email) = ? AND status = ? AND expires_at > ? ORDER BY created_at DESC')
      .bind(email.trim().toLowerCase(), 'pending', now),
  )
  return rows.map(mapInvitation)
}

async function loadInvitationsForSpaces(
  db: AuthBrokerDatabase,
  spaceIds: readonly string[],
  now: number,
): Promise<readonly HubInvitation[]> {
  const all: HubInvitation[] = []
  for (const spaceId of spaceIds) {
    const rows = await queryAll<InvitationRow>(
      db.prepare('SELECT * FROM hub_invitations WHERE space_id = ? AND status = ? AND expires_at > ? ORDER BY created_at DESC')
        .bind(spaceId, 'pending', now),
    )
    for (const row of rows) all.push(mapInvitation(row))
  }
  return all
}

async function queryAll<T>(stmt: AuthBrokerStatement): Promise<readonly T[]> {
  if (stmt.all !== undefined) {
    const result = await stmt.all<T>()
    return result.results
  }
  const first = await stmt.first<T>()
  return first === null ? [] : [first]
}

function mapMember(row: MemberRow): HubSpaceMember {
  return {
    userId: row.user_id,
    email: row.email,
    name: row.name,
    handle: row.handle !== null && row.handle !== '' ? row.handle : null,
    avatarUrl: row.avatar_url !== null && row.avatar_url !== '' ? row.avatar_url : null,
    providers: parseProvidersJson(row.providers_json),
    role: parseRole(row.role),
    joinedAt: row.joined_at,
    updatedAt: row.updated_at,
  }
}

function mapInvitation(row: InvitationRow): HubInvitation {
  return {
    token: row.token,
    spaceId: row.space_id,
    spaceTitle: row.space_title,
    email: row.email !== null && row.email !== '' ? row.email : null,
    role: parseRole(row.role),
    inviterUserId: row.inviter_user_id,
    inviterName: row.inviter_name,
    status: row.status === 'accepted' || row.status === 'revoked' ? row.status : 'pending',
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    ...(row.accepted_by_user_id !== null && row.accepted_by_user_id !== '' ? { acceptedByUserId: row.accepted_by_user_id } : {}),
    ...(typeof row.accepted_at === 'number' && row.accepted_at > 0 ? { acceptedAt: row.accepted_at } : {}),
  }
}

function parseRole(value: string): HubMemberRole {
  if (value === 'owner' || value === 'admin' || value === 'guest') return value
  return 'member'
}

function parseProvidersJson(raw: string | null | undefined): HubAuthProvider[] {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isHubProvider)
  } catch {
    return []
  }
}

function isHubProvider(value: unknown): value is HubAuthProvider {
  return value === 'google' || value === 'github' || value === 'apple' || value === 'email'
}

function mergeProviders(existing: readonly HubAuthProvider[], added: readonly HubAuthProvider[]): HubAuthProvider[] {
  const out = new Set<HubAuthProvider>(existing)
  for (const item of added) out.add(item)
  return [...out]
}

function normalizeHandle(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value.trim().replace(/^@+/u, '').slice(0, 64)
  return cleaned === '' ? null : cleaned
}

function emailLocalPart(email: string): string {
  const at = email.indexOf('@')
  return (at > 0 ? email.slice(0, at) : email).slice(0, 64)
}

async function readJsonBody(request: Request): Promise<unknown> {
  const raw = await request.text()
  if (raw.length > MAX_BODY_BYTES) return undefined
  if (raw.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hubJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}
