/** Optional Host HTTP endpoints exposing release update status for Web and CLI clients. */

import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-connection'
import type {} from '@moonweaveai/orsus-host-webserver'

/** Endpoint path returning cached or freshly checked release status. */
export const UPDATE_STATUS_PATH = '/api/updates/status'

/** Endpoint path triggering an immediate release check. */
export const UPDATE_CHECK_PATH = '/api/updates/check'

/** Global capability flag injected into index HTML when the Host mounts the update status routes. */
export const HOST_UPDATE_STATUS_GLOBAL = '__ORSUS_HOST_UPDATE_STATUS__'

/** Default GitHub repository polled for release metadata. */
export const DEFAULT_HOST_UPDATE_REPO = 'Moonweave-AI/orsus'

/** Default GitHub API origin used by the Host status endpoint. */
export const DEFAULT_HOST_GITHUB_API_BASE = 'https://api.github.com'

const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1_000
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000

/** JSON payload returned by `/api/updates/status` and `/api/updates/check`. */
export interface HostUpdateStatusPayload {
  readonly phase: 'idle' | 'available' | 'error'
  readonly currentVersion: string
  readonly version?: string
  readonly notes?: readonly string[]
  readonly publishedAt?: string
  readonly releaseUrl?: string
  readonly checkedAt: string
}

/** Options for {@link installDesktopUpdateStatusEndpoint}. */
export interface DesktopUpdateStatusOptions {
  readonly currentVersion?: string
  readonly repository?: string
  readonly apiBaseUrl?: string
  readonly cacheTtlMs?: number
  readonly requestTimeoutMs?: number
  readonly fetchImpl?: typeof fetch
}

interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (string | number)[]
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u

/**
 * Parse a SemVer 2.0 version string into numeric core components and prerelease identifiers.
 * @param raw - Candidate version or git tag string.
 * @returns Parsed version components, or `null` when invalid.
 */
export function parseSimpleSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(raw.trim())
  if (match === null) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null
  const preRaw = match[4]
  const prerelease = preRaw === undefined
    ? []
    : preRaw.split('.').map(part => (/^\d+$/u.test(part) ? Number(part) : part))
  return { major, minor, patch, prerelease }
}

/**
 * Compare two SemVer 2.0 version strings.
 * @param left - Candidate version.
 * @param right - Baseline version.
 * @returns `true` when `left` is strictly greater than `right`.
 */
export function isNewerSemver(left: string, right: string): boolean {
  const a = parseSimpleSemver(left)
  const b = parseSimpleSemver(right)
  if (a === null || b === null) return false
  if (a.major !== b.major) return a.major > b.major
  if (a.minor !== b.minor) return a.minor > b.minor
  if (a.patch !== b.patch) return a.patch > b.patch
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return false
  if (a.prerelease.length === 0) return true
  if (b.prerelease.length === 0) return false
  const limit = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < limit; index++) {
    const leftPart = a.prerelease[index]
    const rightPart = b.prerelease[index]
    if (leftPart === undefined) return false
    if (rightPart === undefined) return true
    if (leftPart === rightPart) continue
    if (typeof leftPart === 'number' && typeof rightPart === 'number') return leftPart > rightPart
    if (typeof leftPart === 'number') return false
    if (typeof rightPart === 'number') return true
    return leftPart > rightPart
  }
  return false
}

function normalizeTag(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (parseSimpleSemver(trimmed) === null) return undefined
  return trimmed.startsWith('v') || trimmed.startsWith('V') ? trimmed.slice(1) : trimmed
}

function parseReleaseNotes(body: unknown): readonly string[] {
  if (typeof body !== 'string') return []
  return body
    .slice(0, 12_000)
    .split(/\r?\n/u)
    .map(line => line.trim().replace(/^#{1,6}\s+/u, '').replace(/^[-*•]\s+/u, ''))
    .filter(Boolean)
}

function normalizeRepo(raw: string): string {
  const stripped = raw.trim().replace(/^https?:\/\/github\.com\//iu, '').replace(/\.git$/iu, '').replace(/^\/+|\/+$/gu, '')
  return /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u.test(stripped) ? stripped : DEFAULT_HOST_UPDATE_REPO
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

interface RawReleaseItem {
  readonly tag_name?: unknown
  readonly body?: unknown
  readonly draft?: unknown
  readonly prerelease?: unknown
  readonly published_at?: unknown
  readonly created_at?: unknown
  readonly html_url?: unknown
}

/**
 * Register optional Host HTTP routes (`GET /api/updates/status` and
 * `POST /api/updates/check`) so Web and CLI clients receive clean version
 * notifications without requiring the Electron preload bridge.
 * @param ctx - Booted Host Cordis context providing `webServer` and `connection`.
 * @param options - Optional version, repository, timeout, and fetch overrides.
 */
function readDefaultHostVersion(): string {
  const fromEnv = process.env.ORSUS_CLIENT_VERSION?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  const fromNpm = process.env.npm_package_version?.trim()
  if (fromNpm !== undefined && fromNpm !== '') return fromNpm
  try {
    const manifest: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    if (typeof manifest === 'object' && manifest !== null && 'version' in manifest
      && typeof (manifest as { version?: unknown }).version === 'string') {
      const version = (manifest as { version: string }).version.trim()
      if (version !== '') return version
    }
  } catch (_error) {
    // Package manifest is optional in stripped runtimes; fall back to sentinel version.
  }
  return '0.0.0'
}

export function installDesktopUpdateStatusEndpoint(
  ctx: Context,
  options: DesktopUpdateStatusOptions = {},
): void {
  const currentVersion = (options.currentVersion ?? readDefaultHostVersion()).trim()
  const repository = normalizeRepo(options.repository ?? process.env.ORSUS_DESKTOP_GITHUB_RELEASES_REPO ?? DEFAULT_HOST_UPDATE_REPO)
  const apiBase = (options.apiBaseUrl ?? process.env.ORSUS_DESKTOP_GITHUB_API_BASE_URL ?? DEFAULT_HOST_GITHUB_API_BASE).replace(/\/+$/u, '')
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  let cached: { readonly payload: HostUpdateStatusPayload; readonly expiresAt: number } | undefined
  let inflight: Promise<HostUpdateStatusPayload> | undefined

  const fetchJson = async (url: string, allowNotFound: boolean): Promise<unknown> => {
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort(new Error('ETIMEDOUT')) }, requestTimeoutMs)
    try {
      const response = await fetchImpl(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Orsus-Host/${currentVersion}`,
        },
        signal: controller.signal,
      })
      if (allowNotFound && response.status === 404) return null
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
      const payload: unknown = await response.json()
      return payload
    } finally {
      clearTimeout(timer)
    }
  }

  const probe = async (): Promise<HostUpdateStatusPayload> => {
    const checkedAt = new Date().toISOString()
    const parsedCurrent = parseSimpleSemver(currentVersion)
    if (parsedCurrent === null) {
      return { phase: 'idle', currentVersion, checkedAt }
    }
    const includePrerelease = parsedCurrent.prerelease.length > 0
    try {
      const candidates: RawReleaseItem[] = []
      const latest = await fetchJson(`${apiBase}/repos/${repository}/releases/latest`, true)
      if (latest !== null && typeof latest === 'object') candidates.push(latest)
      if (includePrerelease || latest === null) {
        const list = await fetchJson(`${apiBase}/repos/${repository}/releases?per_page=20`, false)
        if (Array.isArray(list)) {
          for (const item of list) {
            if (typeof item === 'object' && item !== null) candidates.push(item as RawReleaseItem)
          }
        }
      }
      let best: {
        readonly version: string
        readonly notes: readonly string[]
        readonly publishedAt: string
        readonly releaseUrl: string
      } | undefined
      for (const item of candidates) {
        if (item.draft === true || typeof item.tag_name !== 'string') continue
        const version = normalizeTag(item.tag_name)
        if (version === undefined) continue
        const parsedCandidate = parseSimpleSemver(version)
        const isPre = item.prerelease === true || (parsedCandidate !== null && parsedCandidate.prerelease.length > 0)
        if (isPre && !includePrerelease) continue
        if (!isNewerSemver(version, currentVersion)) continue
        if (best === undefined || isNewerSemver(version, best.version)) {
          best = {
            version,
            notes: parseReleaseNotes(item.body),
            publishedAt: typeof item.published_at === 'string' && item.published_at !== ''
              ? item.published_at
              : typeof item.created_at === 'string' ? item.created_at : '',
            releaseUrl: typeof item.html_url === 'string' ? item.html_url : '',
          }
        }
      }
      if (best === undefined) {
        return { phase: 'idle', currentVersion, checkedAt }
      }
      return {
        phase: 'available',
        currentVersion,
        version: best.version,
        ...(best.notes.length > 0 ? { notes: best.notes } : {}),
        ...(best.publishedAt !== '' ? { publishedAt: best.publishedAt } : {}),
        ...(best.releaseUrl !== '' ? { releaseUrl: best.releaseUrl } : {}),
        checkedAt,
      }
    } catch (_error) {
      // Offline or rate-limited Web/CLI hosts degrade silently to idle without breaking the shell.
      return { phase: 'idle', currentVersion, checkedAt }
    }
  }

  const getStatus = (force: boolean): Promise<HostUpdateStatusPayload> => {
    if (!force && cached !== undefined && Date.now() < cached.expiresAt) {
      return Promise.resolve(cached.payload)
    }
    inflight ??= probe().then((payload) => {
      cached = { payload, expiresAt: Date.now() + cacheTtlMs }
      return payload
    }).finally(() => {
      inflight = undefined
    })
    return inflight
  }

  const rejected = (req: IncomingMessage, res: ServerResponse): boolean => {
    const rejection = ctx.connection.requestRejection(req)
    if (rejection === undefined) return false
    res.statusCode = rejection
    res.end()
    return true
  }

  ctx.effect(() => ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: HOST_UPDATE_STATUS_GLOBAL, value: true })
  }), 'desktop-host: update status capability')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: UPDATE_STATUS_PATH,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET' })
        res.end()
        return
      }
      sendJson(res, 200, await getStatus(false))
    },
  }), `desktop-host: GET ${UPDATE_STATUS_PATH}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: UPDATE_CHECK_PATH,
    handler: async (req, res) => {
      if (rejected(req, res)) return
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      sendJson(res, 200, await getStatus(true))
    },
  }), `desktop-host: POST ${UPDATE_CHECK_PATH}`)
}
