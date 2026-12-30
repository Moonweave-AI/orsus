/**
 * Zero-dependency standalone Orsus Coordination Hub server (`node:http` + `node:sqlite`).
 * Runs directly on Node 22.19+ / 24+ with no native addon compilation or external npm packages.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const FLOW_MS = 600_000
const TICKET_MS = 120_000
const HUB_SESSION_MS = 30 * 24 * 60 * 60 * 1000
const DEFAULT_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const PASSWORD_ITERATIONS = 100_000
const MAX_BODY_BYTES = 128_000
const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/u

/**
 * Open a Node built-in SQLite database and wrap it in an async D1-compatible adapter.
 * @param {string} dbPath - SQLite file path or `:memory:`.
 * @returns {{ prepare: Function, close: () => void }}
 */
export function createSqliteBrokerDatabase(dbPath = ':memory:') {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true })
  }
  const sqlite = new DatabaseSync(dbPath)
  sqlite.exec('PRAGMA journal_mode = WAL;')
  sqlite.exec('PRAGMA foreign_keys = ON;')
  return {
    prepare(query) {
      const stmt = sqlite.prepare(query)
      let params = []
      return {
        bind(...values) {
          params = values
          return this
        },
        first() {
          const row = stmt.get(...params)
          return Promise.resolve(row === undefined ? null : row)
        },
        all() {
          return Promise.resolve({ results: stmt.all(...params) })
        },
        run() {
          return Promise.resolve(stmt.run(...params))
        },
      }
    },
    close() {
      sqlite.close()
    },
  }
}

async function aesKey(secret) {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function sealJson(secret, payload) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encoded = new TextEncoder().encode(JSON.stringify(payload))
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), encoded))
  const out = new Uint8Array(iv.length + box.length)
  out.set(iv, 0)
  out.set(box, iv.length)
  return Buffer.from(out).toString('base64url')
}

export async function openJson(secret, sealed) {
  if (typeof sealed !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(sealed)) return undefined
  const bytes = Buffer.from(sealed, 'base64url')
  if (bytes.length < 28) return undefined
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.subarray(0, 12) },
      await aesKey(secret),
      bytes.subarray(12),
    )
    return JSON.parse(new TextDecoder().decode(plain))
  } catch {
    return undefined
  }
}

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PASSWORD_ITERATIONS }, key, 256)
  return Buffer.from(bits).toString('base64url')
}

function sameString(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false
  let diff = 0
  for (let i = 0; i < left.length; i += 1) diff |= left.charCodeAt(i) ^ right.charCodeAt(i)
  return diff === 0
}

function usableEmail(value) {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase()
  if (normalized.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(normalized)) return undefined
  return normalized
}

function emailLocalPart(email) {
  const at = email.indexOf('@')
  return (at > 0 ? email.slice(0, at) : email).slice(0, 64)
}

function normalizeHandle(value) {
  if (typeof value !== 'string') return null
  const cleaned = value.trim().replace(/^@+/u, '').slice(0, 64)
  return cleaned === '' ? null : cleaned
}

function httpsPicture(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > 2_000) return undefined
  try {
    const url = new URL(trimmed)
    return url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

function isHubProvider(value) {
  return value === 'google' || value === 'github' || value === 'apple' || value === 'email'
}

function parseProviders(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isHubProvider) : []
  } catch {
    return []
  }
}

function mergeProviders(a, b) {
  return [...new Set([...a, ...b])]
}

function parseRole(value) {
  return value === 'owner' || value === 'admin' || value === 'guest' ? value : 'member'
}

async function ensureSchema(db) {
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, handle TEXT, avatar_url TEXT, providers_json TEXT, updated_at INTEGER)',
  ).run()
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS hub_spaces (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner_user_id TEXT NOT NULL, updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL)',
  ).run()
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS hub_space_members (space_id TEXT NOT NULL, user_id TEXT NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL, handle TEXT, avatar_url TEXT, providers_json TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (space_id, user_id))',
  ).run()
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS hub_invitations (token TEXT PRIMARY KEY, space_id TEXT NOT NULL, space_title TEXT NOT NULL, email TEXT, role TEXT NOT NULL, inviter_user_id TEXT NOT NULL, inviter_name TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, accepted_by_user_id TEXT, accepted_at INTEGER)',
  ).run()
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

function textResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

async function issueHubToken(secret, userId, email, now) {
  return sealJson(secret, { kind: 'hub-session', userId, email: email.toLowerCase(), exp: now + HUB_SESSION_MS })
}

async function verifyHubToken(secret, token, now) {
  const opened = await openJson(secret, token)
  if (!opened || typeof opened !== 'object' || opened.kind !== 'hub-session') return undefined
  if (typeof opened.userId !== 'string' || opened.userId.trim() === '') return undefined
  const email = usableEmail(opened.email)
  if (!email || typeof opened.exp !== 'number' || opened.exp < now) return undefined
  return { userId: opened.userId, email }
}

function mapMember(row) {
  return {
    userId: row.user_id,
    email: row.email,
    name: row.name,
    handle: row.handle || null,
    avatarUrl: row.avatar_url || null,
    providers: parseProviders(row.providers_json),
    role: parseRole(row.role),
    joinedAt: row.joined_at,
    updatedAt: row.updated_at,
  }
}

function mapInvitation(row) {
  return {
    token: row.token,
    spaceId: row.space_id,
    spaceTitle: row.space_title,
    email: row.email || null,
    role: parseRole(row.role),
    inviterUserId: row.inviter_user_id,
    inviterName: row.inviter_name,
    status: row.status === 'accepted' || row.status === 'revoked' ? row.status : 'pending',
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    ...(row.accepted_by_user_id ? { acceptedByUserId: row.accepted_by_user_id } : {}),
    ...(row.accepted_at ? { acceptedAt: row.accepted_at } : {}),
  }
}

async function loadUserSpaces(db, userId) {
  const { results: spaceRows } = await db.prepare(
    'SELECT s.id, s.title, s.owner_user_id, s.created_at, s.updated_at FROM hub_spaces s INNER JOIN hub_space_members m ON m.space_id = s.id WHERE m.user_id = ? ORDER BY s.updated_at DESC',
  ).bind(userId).all()
  const spaces = []
  for (const row of spaceRows) {
    const { results: memberRows } = await db.prepare(
      'SELECT * FROM hub_space_members WHERE space_id = ? ORDER BY joined_at ASC',
    ).bind(row.id).all()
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

async function loadPendingForEmail(db, email, now) {
  const { results } = await db.prepare(
    'SELECT * FROM hub_invitations WHERE LOWER(email) = ? AND status = ? AND expires_at > ? ORDER BY created_at DESC',
  ).bind(email.toLowerCase(), 'pending', now).all()
  return results.map(mapInvitation)
}

async function upsertMember(db, spaceId, user, role, now) {
  await db.prepare(
    'INSERT INTO hub_space_members (space_id, user_id, email, name, handle, avatar_url, providers_json, role, joined_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) '
    + 'ON CONFLICT(space_id, user_id) DO UPDATE SET email = excluded.email, name = excluded.name, handle = excluded.handle, avatar_url = excluded.avatar_url, providers_json = excluded.providers_json, role = excluded.role, updated_at = excluded.updated_at',
  ).bind(
    spaceId, user.userId, user.email, user.name, user.handle ?? '', user.avatarUrl ?? '',
    JSON.stringify(user.providers), role, now, now,
  ).run()
}

async function readJsonBody(request) {
  const raw = await request.text()
  if (raw.length > MAX_BODY_BYTES) return undefined
  if (raw.trim() === '') return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function loopbackOrigin(value) {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.port === '') return undefined
    const port = Number(url.port)
    if (port < 1 || port > 65535) return undefined
    return `${url.protocol}//${url.hostname}:${port}`
  } catch {
    return undefined
  }
}

function providerAuthUrl(provider, clientId, redirectUri, state, challenge) {
  const url = provider === 'google'
    ? new URL('https://accounts.google.com/o/oauth2/v2/auth')
    : new URL('https://github.com/login/oauth/authorize')
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('scope', provider === 'google' ? 'openid email profile' : 'read:user user:email')
  return url.href
}

/**
 * Handle one Fetch-API Request against the Coordination Hub.
 * @param {Request} request
 * @param {object} env
 * @param {number} [now]
 * @returns {Promise<Response>}
 */
export async function handleHubRequest(request, env, now = Date.now()) {
  if (!env.TICKET_KEY) return textResponse('Hub TICKET_KEY is not configured', 500)
  const url = new URL(request.url)
  const origin = env.PUBLIC_ORIGIN ? new URL(env.PUBLIC_ORIGIN).origin : url.origin
  if (env.PUBLIC_ORIGIN && env.allowHttpOrigin !== true && !origin.startsWith('https://')) {
    return textResponse('Hub PUBLIC_ORIGIN must be HTTPS unless allowHttpOrigin is enabled', 500)
  }

  const path = url.pathname
  if (request.method === 'GET' && path === '/') return textResponse('Orsus', 200)
  if (request.method === 'GET' && (path === '/health' || path === '/.well-known/orsus-coordination')) {
    return jsonResponse({
      ok: true,
      service: 'orsus-coordination-hub',
      version: 1,
      providers: {
        google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
        github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
        email: Boolean(env.DB),
      },
      features: ['auth', 'spaces', 'invitations'],
    })
  }

  const db = env.DB
  if (!db) return jsonResponse({ error: 'Database is not configured' }, 500)
  await ensureSchema(db)

  if (request.method === 'POST' && (path === '/email/register' || path === '/email/login')) {
    const body = await readJsonBody(request)
    if (!body) return textResponse('Bad request', 400)
    const email = usableEmail(body.email)
    const password = typeof body.password === 'string' ? body.password : undefined
    if (!email || !password || password.length < 8 || password.length > 128) return textResponse('Bad request', 400)
    if (path === '/email/register') {
      const salt = crypto.getRandomValues(new Uint8Array(16))
      const hash = await passwordHash(password, salt)
      const id = randomUUID()
      const handle = emailLocalPart(email)
      const name = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim().slice(0, 200) : handle
      const providers = ['email']
      try {
        await db.prepare(
          'INSERT INTO users (id, email, name, salt, hash, handle, avatar_url, providers_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(id, email, name, Buffer.from(salt).toString('base64url'), hash, handle, '', JSON.stringify(providers), now).run()
      } catch (err) {
        const conflict = err instanceof Error && err.message.includes('UNIQUE')
        return textResponse(conflict ? 'Conflict' : 'Storage', conflict ? 409 : 500)
      }
      const hubToken = await issueHubToken(env.TICKET_KEY, id, email, now)
      return jsonResponse({ id, email, name, handle, avatarUrl: null, providers, hubToken })
    }
    const row = await db.prepare('SELECT id, email, name, salt, hash, handle, avatar_url, providers_json FROM users WHERE email = ?')
      .bind(email).first()
    const salt = row ? Buffer.from(row.salt, 'base64url') : new Uint8Array(16)
    const actual = await passwordHash(password, salt)
    if (!row || !sameString(actual, row.hash)) return textResponse('Rejected', 401)
    const handle = normalizeHandle(row.handle) ?? emailLocalPart(row.email)
    const providers = mergeProviders(parseProviders(row.providers_json), ['email'])
    const hubToken = await issueHubToken(env.TICKET_KEY, row.id, row.email, now)
    return jsonResponse({ id: row.id, email: row.email, name: row.name, handle, avatarUrl: row.avatar_url || null, providers, hubToken })
  }

  if (request.method === 'GET' && path === '/oauth/start') {
    const provider = url.searchParams.get('provider')
    const desktopState = url.searchParams.get('state')
    const returnOrigin = loopbackOrigin(url.searchParams.get('return_origin'))
    const clientId = provider === 'google' ? env.GOOGLE_CLIENT_ID : provider === 'github' ? env.GITHUB_CLIENT_ID : ''
    const clientSecret = provider === 'google' ? env.GOOGLE_CLIENT_SECRET : provider === 'github' ? env.GITHUB_CLIENT_SECRET : ''
    if ((provider !== 'google' && provider !== 'github') || !desktopState || !STATE_RE.test(desktopState) || !returnOrigin || !clientId || !clientSecret) {
      return textResponse('Bad request', 400)
    }
    const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
    const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url')
    const sealed = await sealJson(env.TICKET_KEY, { kind: 'flow', provider, desktopState, returnOrigin, verifier, exp: now + FLOW_MS })
    return new Response(null, {
      status: 302,
      headers: {
        location: providerAuthUrl(provider, clientId, `${origin}/oauth/callback`, sealed, challenge),
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    })
  }

  if (request.method === 'POST' && path === '/oauth/redeem') {
    const body = await readJsonBody(request)
    if (!body || typeof body.ticket !== 'string') return textResponse('Bad request', 400)
    const ticket = await openJson(env.TICKET_KEY, body.ticket)
    if (!ticket || ticket.kind !== 'ticket' || typeof ticket.exp !== 'number' || ticket.exp < now) {
      return textResponse('Bad request', 400)
    }
    const email = usableEmail(ticket.email)
    if (!email) return textResponse('Bad request', 400)
    const handle = normalizeHandle(ticket.handle) ?? emailLocalPart(email)
    const avatarUrl = httpsPicture(ticket.picture) ?? null
    const existing = await db.prepare('SELECT id, name, handle, avatar_url, providers_json FROM users WHERE email = ?').bind(email).first()
    let userId
    let providers
    if (existing) {
      userId = existing.id
      providers = mergeProviders(parseProviders(existing.providers_json), [ticket.provider])
      await db.prepare('UPDATE users SET name = ?, handle = ?, avatar_url = ?, providers_json = ?, updated_at = ? WHERE id = ?')
        .bind(ticket.name || existing.name, handle, avatarUrl ?? existing.avatar_url ?? '', JSON.stringify(providers), now, userId).run()
    } else {
      userId = randomUUID()
      providers = [ticket.provider]
      await db.prepare(
        'INSERT INTO users (id, email, name, salt, hash, handle, avatar_url, providers_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(userId, email, ticket.name || handle, '', '', handle, avatarUrl ?? '', JSON.stringify(providers), now).run()
    }
    const hubToken = await issueHubToken(env.TICKET_KEY, userId, email, now)
    return jsonResponse({
      provider: ticket.provider, subject: ticket.subject, email, name: ticket.name, state: ticket.state,
      handle, providers, userId, hubToken, ...(avatarUrl ? { picture: avatarUrl, avatarUrl } : {}),
    })
  }

  const invitePreview = /^\/(?:v1\/)?(?:invitations|invites)\/([^/]+)$/u.exec(path)
  if (invitePreview && request.method === 'GET') {
    const token = decodeURIComponent(invitePreview[1])
    const row = await db.prepare('SELECT * FROM hub_invitations WHERE token = ?').bind(token).first()
    if (!row) return jsonResponse({ error: 'Invitation not found' }, 404)
    if (row.status !== 'pending' || row.expires_at <= now) {
      return jsonResponse({ error: 'Invitation is no longer active', status: row.expires_at <= now ? 'expired' : row.status }, 410)
    }
    const invitation = mapInvitation(row)
    return jsonResponse({ invite: invitation, invitation })
  }

  // All remaining routes require Bearer <hubToken> or Cookie orsus_hub_token=<hubToken>.
  const authHeader = request.headers.get('authorization') ?? ''
  const bearerMatch = /^Bearer\s+(.+)$/iu.exec(authHeader.trim())
  let rawToken = bearerMatch ? bearerMatch[1].trim() : ''
  if (!rawToken) {
    for (const part of (request.headers.get('cookie') ?? '').split(';')) {
      const eq = part.indexOf('=')
      if (eq > 0 && part.slice(0, eq).trim() === 'orsus_hub_token') {
        rawToken = decodeURIComponent(part.slice(eq + 1).trim())
        break
      }
    }
  }
  if (!rawToken) return jsonResponse({ error: 'Missing bearer token' }, 401)
  const session = await verifyHubToken(env.TICKET_KEY, rawToken, now)
  if (!session) return jsonResponse({ error: 'Invalid or expired bearer token' }, 401)

  const userRow = await db.prepare('SELECT id, email, name, handle, avatar_url, providers_json FROM users WHERE id = ? OR email = ?')
    .bind(session.userId, session.email).first()
  let caller = userRow
    ? {
      userId: userRow.id,
      email: userRow.email,
      name: userRow.name || emailLocalPart(userRow.email),
      handle: normalizeHandle(userRow.handle) ?? emailLocalPart(userRow.email),
      avatarUrl: userRow.avatar_url || null,
      providers: parseProviders(userRow.providers_json),
    }
    : {
      userId: session.userId,
      email: session.email,
      name: emailLocalPart(session.email),
      handle: emailLocalPart(session.email),
      avatarUrl: null,
      providers: [],
    }

  if (request.method === 'GET' && (path === '/me' || path === '/v1/me')) {
    const [spaces, pendingInvitations] = await Promise.all([
      loadUserSpaces(db, caller.userId),
      loadPendingForEmail(db, caller.email, now),
    ])
    return jsonResponse({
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

  if (request.method === 'GET' && path === '/v1/spaces') {
    const spaces = await loadUserSpaces(db, caller.userId)
    return jsonResponse({ spaces })
  }

  if (request.method === 'POST' && path === '/v1/spaces') {
    const body = await readJsonBody(request)
    if (!body) return jsonResponse({ error: 'Invalid JSON body' }, 400)
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : ''
    if (!title) return jsonResponse({ error: 'Space title is required' }, 400)
    const spaceId = typeof body.id === 'string' && body.id.trim() !== '' ? body.id.trim().slice(0, 128) : randomUUID()
    const existingSpace = await db.prepare('SELECT id FROM hub_spaces WHERE id = ?').bind(spaceId).first()
    if (!existingSpace) {
      await db.prepare('INSERT INTO hub_spaces (id, title, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(spaceId, title, caller.userId, now, now).run()
      await upsertMember(db, spaceId, caller, 'owner', now)
    } else {
      const member = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, caller.userId).first()
      if (!member || (member.role !== 'owner' && member.role !== 'admin')) return jsonResponse({ error: 'Forbidden' }, 403)
      await db.prepare('UPDATE hub_spaces SET title = ?, updated_at = ? WHERE id = ?').bind(title, now, spaceId).run()
    }
    const spaces = await loadUserSpaces(db, caller.userId)
    return jsonResponse({ space: spaces.find(item => item.id === spaceId) }, 201)
  }

  if (request.method === 'POST' && (path === '/spaces/sync' || path === '/v1/spaces/sync')) {
    const body = await readJsonBody(request)
    if (!body) return jsonResponse({ error: 'Invalid JSON body' }, 400)
    if (body.profile && typeof body.profile === 'object') {
      const nextName = typeof body.profile.name === 'string' && body.profile.name.trim() !== '' ? body.profile.name.trim().slice(0, 200) : caller.name
      const nextHandle = normalizeHandle(body.profile.handle) ?? caller.handle
      const nextAvatar = typeof body.profile.avatarUrl === 'string' && body.profile.avatarUrl.trim() !== '' ? body.profile.avatarUrl.trim().slice(0, 2_000) : caller.avatarUrl
      const nextProviders = mergeProviders(caller.providers, Array.isArray(body.profile.providers) ? body.profile.providers.filter(isHubProvider) : [])
      caller = { ...caller, name: nextName, handle: nextHandle, avatarUrl: nextAvatar, providers: nextProviders }
      await db.prepare(
        'INSERT INTO users (id, email, name, salt, hash, handle, avatar_url, providers_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) '
        + 'ON CONFLICT(id) DO UPDATE SET name = excluded.name, handle = excluded.handle, avatar_url = excluded.avatar_url, providers_json = excluded.providers_json, updated_at = excluded.updated_at',
      ).bind(caller.userId, caller.email, caller.name, '', '', caller.handle ?? '', caller.avatarUrl ?? '', JSON.stringify(caller.providers), now).run()
    }
    await db.prepare(
      'UPDATE hub_space_members SET email = ?, name = ?, handle = ?, avatar_url = ?, providers_json = ?, updated_at = ? WHERE user_id = ?',
    ).bind(caller.email, caller.name, caller.handle ?? '', caller.avatarUrl ?? '', JSON.stringify(caller.providers), now, caller.userId).run()

    if (Array.isArray(body.spaces)) {
      for (const rawSpace of body.spaces) {
        if (!rawSpace || typeof rawSpace !== 'object') continue
        const spaceId = typeof rawSpace.id === 'string' ? rawSpace.id.trim() : ''
        const title = typeof rawSpace.title === 'string' ? rawSpace.title.trim().slice(0, 200) : ''
        if (!spaceId || spaceId.length > 128 || !title) continue
        const existingSpace = await db.prepare('SELECT id FROM hub_spaces WHERE id = ?').bind(spaceId).first()
        if (!existingSpace) {
          await db.prepare('INSERT INTO hub_spaces (id, title, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
            .bind(spaceId, title, caller.userId, now, now).run()
          await upsertMember(db, spaceId, caller, 'owner', now)
        } else {
          const member = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, caller.userId).first()
          if (member && (member.role === 'owner' || member.role === 'admin')) {
            await db.prepare('UPDATE hub_spaces SET title = ?, updated_at = ? WHERE id = ?').bind(title, now, spaceId).run()
          }
        }
      }
    }

    const pending = await loadPendingForEmail(db, caller.email, now)
    for (const inv of pending) {
      await db.prepare('UPDATE hub_invitations SET status = ?, accepted_by_user_id = ?, accepted_at = ? WHERE token = ?')
        .bind('accepted', caller.userId, now, inv.token).run()
      const existingMember = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(inv.spaceId, caller.userId).first()
      await upsertMember(db, inv.spaceId, caller, existingMember ? parseRole(existingMember.role) : inv.role, now)
    }

    const spaces = await loadUserSpaces(db, caller.userId)
    const invitations = []
    for (const space of spaces) {
      const { results } = await db.prepare('SELECT * FROM hub_invitations WHERE space_id = ? AND status = ? AND expires_at > ? ORDER BY created_at DESC')
        .bind(space.id, 'pending', now).all()
      for (const row of results) invitations.push(mapInvitation(row))
    }
    return jsonResponse({ user: caller, spaces, invitations, pendingInvitations: [] })
  }

  const spaceMembersList = /^\/(?:v1\/)?spaces\/([^/]+)\/members$/u.exec(path)
  if (spaceMembersList && request.method === 'GET') {
    const spaceId = decodeURIComponent(spaceMembersList[1])
    const membership = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, caller.userId).first()
    if (!membership) return jsonResponse({ error: 'Forbidden' }, 403)
    const { results } = await db.prepare('SELECT * FROM hub_space_members WHERE space_id = ? ORDER BY joined_at ASC').bind(spaceId).all()
    return jsonResponse({ spaceId, members: results.map(mapMember) })
  }

  const spaceInviteCreate = /^\/(?:v1\/)?spaces\/([^/]+)\/(?:invitations|invites)$/u.exec(path)
  if (spaceInviteCreate && request.method === 'POST') {
    const spaceId = decodeURIComponent(spaceInviteCreate[1])
    const space = await db.prepare('SELECT * FROM hub_spaces WHERE id = ?').bind(spaceId).first()
    if (!space) return jsonResponse({ error: 'Space not found' }, 404)
    const membership = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, caller.userId).first()
    if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) return jsonResponse({ error: 'Forbidden' }, 403)
    const body = await readJsonBody(request)
    if (!body) return jsonResponse({ error: 'Invalid JSON body' }, 400)
    const rawEmail = typeof body.email === 'string' ? body.email.trim() : ''
    let targetEmail = null
    if (rawEmail !== '') {
      targetEmail = usableEmail(rawEmail) ?? null
      if (!targetEmail) return jsonResponse({ error: 'Invalid email address' }, 400)
    }
    const role = body.role === 'admin' || body.role === 'guest' || body.role === 'member' ? body.role : 'member'
    const ttlMs = typeof body.expiresInMs === 'number' && Number.isFinite(body.expiresInMs) && body.expiresInMs > 0
      ? Math.min(MAX_INVITE_TTL_MS, Math.max(60_000, Math.round(body.expiresInMs)))
      : DEFAULT_INVITE_TTL_MS
    const spaceTitle = typeof body.spaceTitle === 'string' && body.spaceTitle.trim() !== '' ? body.spaceTitle.trim().slice(0, 200) : space.title
    const token = randomUUID().replaceAll('-', '')
    const expiresAt = now + ttlMs
    await db.prepare(
      'INSERT INTO hub_invitations (token, space_id, space_title, email, role, inviter_user_id, inviter_name, status, created_at, expires_at, accepted_by_user_id, accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(token, spaceId, spaceTitle, targetEmail ?? '', role, caller.userId, caller.name, 'pending', now, expiresAt, '', 0).run()
    const invitation = { token, spaceId, spaceTitle, email: targetEmail, role, inviterUserId: caller.userId, inviterName: caller.name, status: 'pending', createdAt: now, expiresAt }
    return jsonResponse({ invite: invitation, invitation }, 201)
  }

  const spaceInviteDelete = /^\/(?:v1\/)?spaces\/([^/]+)\/(?:invitations|invites)\/([^/]+)$/u.exec(path)
  if (spaceInviteDelete && request.method === 'DELETE') {
    const spaceId = decodeURIComponent(spaceInviteDelete[1])
    const token = decodeURIComponent(spaceInviteDelete[2])
    const membership = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, caller.userId).first()
    if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) return jsonResponse({ error: 'Forbidden' }, 403)
    const existing = await db.prepare('SELECT token FROM hub_invitations WHERE token = ? AND space_id = ?').bind(token, spaceId).first()
    if (!existing) return jsonResponse({ error: 'Invitation not found' }, 404)
    await db.prepare('UPDATE hub_invitations SET status = ? WHERE token = ? AND space_id = ?').bind('revoked', token, spaceId).run()
    return jsonResponse({ ok: true, token })
  }

  const inviteDeleteByToken = /^\/(?:v1\/)?(?:invitations|invites)\/([^/]+)$/u.exec(path)
  if (inviteDeleteByToken && request.method === 'DELETE') {
    const token = decodeURIComponent(inviteDeleteByToken[1])
    const existing = await db.prepare('SELECT token, space_id FROM hub_invitations WHERE token = ?').bind(token).first()
    if (!existing) return jsonResponse({ error: 'Invitation not found' }, 404)
    const membership = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(existing.space_id, caller.userId).first()
    if (!membership || (membership.role !== 'owner' && membership.role !== 'admin')) return jsonResponse({ error: 'Forbidden' }, 403)
    await db.prepare('UPDATE hub_invitations SET status = ? WHERE token = ?').bind('revoked', token).run()
    return jsonResponse({ ok: true, token })
  }

  const inviteAccept = /^\/(?:v1\/)?(?:invitations|invites)\/([^/]+)\/accept$/u.exec(path)
  if (inviteAccept && request.method === 'POST') {
    const token = decodeURIComponent(inviteAccept[1])
    const row = await db.prepare('SELECT * FROM hub_invitations WHERE token = ?').bind(token).first()
    if (!row) return jsonResponse({ error: 'Invitation not found' }, 404)
    if (row.status !== 'pending' || row.expires_at <= now) return jsonResponse({ error: 'Invitation is expired or already used' }, 410)
    await db.prepare('UPDATE hub_invitations SET status = ?, accepted_by_user_id = ?, accepted_at = ? WHERE token = ?')
      .bind('accepted', caller.userId, now, token).run()
    const existingMember = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(row.space_id, caller.userId).first()
    const role = existingMember ? parseRole(existingMember.role) : parseRole(row.role)
    await upsertMember(db, row.space_id, caller, role, now)
    const accepted = { ...mapInvitation(row), status: 'accepted', acceptedByUserId: caller.userId, acceptedAt: now }
    return jsonResponse({ ok: true, spaceId: row.space_id, spaceTitle: row.space_title, role, member: { ...caller, role }, invite: accepted, invitation: accepted })
  }

  const spaceMemberRoute = /^\/(?:v1\/)?spaces\/([^/]+)\/members\/([^/]+)$/u.exec(path)
  if (spaceMemberRoute && request.method === 'PATCH') {
    const spaceId = decodeURIComponent(spaceMemberRoute[1])
    const targetUserId = decodeURIComponent(spaceMemberRoute[2])
    const callerMember = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, caller.userId).first()
    if (!callerMember || (callerMember.role !== 'owner' && callerMember.role !== 'admin')) return jsonResponse({ error: 'Forbidden' }, 403)
    const target = await db.prepare('SELECT * FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, targetUserId).first()
    if (!target) return jsonResponse({ error: 'Member not found' }, 404)
    const body = await readJsonBody(request)
    if (!body || !['owner', 'admin', 'member', 'guest'].includes(body.role)) return jsonResponse({ error: 'Invalid role' }, 400)
    if (callerMember.role !== 'owner' && (target.role === 'owner' || body.role === 'owner')) {
      return jsonResponse({ error: 'Only Space owners can change owner roles' }, 403)
    }
    await db.prepare('UPDATE hub_space_members SET role = ?, updated_at = ? WHERE space_id = ? AND user_id = ?')
      .bind(body.role, now, spaceId, targetUserId).run()
    return jsonResponse({ ok: true, member: { ...mapMember(target), role: body.role, updatedAt: now } })
  }

  if (spaceMemberRoute && request.method === 'DELETE') {
    const spaceId = decodeURIComponent(spaceMemberRoute[1])
    const targetUserId = decodeURIComponent(spaceMemberRoute[2])
    if (targetUserId === caller.userId) return jsonResponse({ error: 'Cannot remove yourself from a Space' }, 400)
    const callerMember = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, caller.userId).first()
    if (!callerMember || (callerMember.role !== 'owner' && callerMember.role !== 'admin')) return jsonResponse({ error: 'Forbidden' }, 403)
    const target = await db.prepare('SELECT role FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, targetUserId).first()
    if (!target) return jsonResponse({ error: 'Member not found' }, 404)
    if (callerMember.role !== 'owner' && target.role === 'owner') return jsonResponse({ error: 'Only Space owners can remove an owner' }, 403)
    await db.prepare('DELETE FROM hub_space_members WHERE space_id = ? AND user_id = ?').bind(spaceId, targetUserId).run()
    return jsonResponse({ ok: true, spaceId, userId: targetUserId })
  }

  return textResponse('Not found', 404)
}

/**
 * Create and start an HTTP Coordination Hub server backed by SQLite.
 * @param {object} [options]
 * @returns {Promise<{ server: import('node:http').Server, origin: string, db: ReturnType<typeof createSqliteBrokerDatabase>, close: () => Promise<void> }>}
 */
export async function createCoordinationHubServer(options = {}) {
  const host = options.host ?? process.env.HOST ?? '0.0.0.0'
  const port = options.port ?? Number(process.env.PORT ?? 8787)
  const dbPath = options.dbPath ?? process.env.DATA_PATH ?? './data/hub.sqlite'
  const db = createSqliteBrokerDatabase(dbPath)
  const ticketKey = options.ticketKey ?? process.env.TICKET_KEY ?? randomUUID()
  const allowHttpOrigin = options.allowHttpOrigin ?? (process.env.ALLOW_HTTP_ORIGIN !== 'false')
  const env = {
    PUBLIC_ORIGIN: options.publicOrigin ?? process.env.PUBLIC_ORIGIN ?? '',
    GOOGLE_CLIENT_ID: options.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '',
    GOOGLE_CLIENT_SECRET: options.googleClientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? '',
    GITHUB_CLIENT_ID: options.githubClientId ?? process.env.GITHUB_CLIENT_ID ?? '',
    GITHUB_CLIENT_SECRET: options.githubClientSecret ?? process.env.GITHUB_CLIENT_SECRET ?? '',
    TICKET_KEY: ticketKey,
    allowHttpOrigin,
    DB: db,
  }

  const server = createServer(async (req, res) => {
    try {
      const address = server.address()
      const boundPort = typeof address === 'object' && address ? address.port : port
      const reqHost = req.headers.host || `127.0.0.1:${boundPort}`
      const scheme = env.PUBLIC_ORIGIN ? new URL(env.PUBLIC_ORIGIN).protocol : 'http:'
      const fullUrl = `${scheme}//${reqHost}${req.url || '/'}`
      const method = req.method || 'GET'
      const chunks = []
      let total = 0
      if (method !== 'GET' && method !== 'HEAD') {
        for await (const chunk of req) {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
          total += buf.byteLength
          if (total > MAX_BODY_BYTES + 1024) {
            res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' }).end('Payload too large')
            return
          }
          chunks.push(buf)
        }
      }
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') headers.set(key, value)
        else if (Array.isArray(value)) headers.set(key, value.join(', '))
      }
      const webReq = new Request(fullUrl, {
        method,
        headers,
        ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
      })
      const webRes = await handleHubRequest(webReq, env)
      const resHeaders = {}
      webRes.headers.forEach((value, key) => { resHeaders[key] = value })
      res.writeHead(webRes.status, resHeaders)
      const buf = Buffer.from(await webRes.arrayBuffer())
      res.end(buf)
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' }).end(
        JSON.stringify({ error: error instanceof Error ? error.message : 'Internal server error' }),
      )
    }
  })

  await new Promise((resolve) => { server.listen(port, host, resolve) })
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host
  const origin = env.PUBLIC_ORIGIN || `http://${displayHost}:${actualPort}`

  return {
    server,
    origin,
    db,
    async close() {
      await new Promise((resolve) => { server.close(() => { resolve() }) })
      db.close()
    },
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  const hub = await createCoordinationHubServer()
  console.log(`[orsus-coordination-hub] listening on ${hub.origin}`)
  const shutdown = () => { void hub.close().then(() => process.exit(0)) }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
