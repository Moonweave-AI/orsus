/** Browser-bound SAML login. The callback verifies an assertion, and the initiating tab redeems it for a Space login. */

import { createHash, randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@moonweaveai/cordis'
import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import { resolvePeerLogin } from '@moonweaveai/cantilune-space'
import { createSamlProvider, isSamlLoopback, trustedSamlUrl } from './saml-trust.ts'

const routePrefix = '/space-sso'
const statusPath = `${routePrefix}/status`
const callbackPath = `${routePrefix}/acs`
const encodedNonce = /^[A-Za-z0-9_-]{43}$/
const maxFormBytes = 4096
const maxCallbackBytes = 1024 * 1024
const formContentType = 'application/x-www-form-urlencoded'

/** Public location and operational limits for the opt-in browser service provider. */
export interface SpaceSamlConfig {
  /** The exact deployed Web application base URL, with HTTPS in network deployments. */
  publicBaseUrl: string
  /** Maximum lifetime of a sign-in from browser start through redemption, in milliseconds. */
  attemptLifetimeMs: number
  /** Maximum simultaneous browser sign-ins held by one Host. */
  maxPendingAttempts: number
  /** Deadline for retrieving the configured IdP metadata, in milliseconds. */
  metadataTimeoutMs: number
}

type SpaceId = Branded<'SpaceId'>
type State = Branded<'SpaceSamlState'>
type SamlProvider = Awaited<ReturnType<typeof createSamlProvider>>
type Phase = { readonly kind: 'preparing' | 'checking' | 'finishing' }
  | { readonly kind: 'awaiting'; readonly verify: SamlProvider['verify'] }
  | { readonly kind: 'verified'; readonly subject: string }

interface Attempt {
  readonly spaceId: SpaceId
  readonly trustUrl: string
  readonly expiresAt: number
  readonly cookieHash: Buffer
  readonly verifierHash: Buffer
  phase: Phase
}

/** Validate the SP's deployment URL and resolve its mount directory.
 * @param value - configured public Web application base URL.
 * @returns canonical base URL with a trailing slash.
 */
export function resolveSamlBase(value: string): URL {
  const url = trustedSamlUrl(value, true)
  if (url.href.includes('?')) throw new Error('saml.publicBaseUrl must not include a query')
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url
}

/** Register the browser flow on the actual Web server and own its in-memory attempts for this mount.
 * @param ctx - peer-auth plugin context with the Space registry.
 * @param config - public Web deployment settings. Without settings, report unavailable on the status route.
 * @returns once the native Web carrier's route registrations are installed or waiting for the carrier.
 */
export async function mountSpaceSaml(ctx: Context, config: SpaceSamlConfig | undefined): Promise<void> {
  const base = config === undefined ? undefined : resolveSamlBase(config.publicBaseUrl)
  const crypto = config === undefined ? undefined : await import('node:crypto')
  ctx.inject(['webServer'], (webCtx) => {
    const flow = config === undefined || base === undefined || crypto === undefined
      ? undefined : new BrowserSignIn(webCtx, config, base, crypto.timingSafeEqual)
    if (flow !== undefined) webCtx.effect(() => () => flow.close(), 'space-peer-auth: SAML attempts')
    const routes = flow === undefined ? [[statusPath, unavailable]] as const : [
      [statusPath, flow.status.bind(flow)], [`${routePrefix}/start`, flow.start.bind(flow)],
      [callbackPath, flow.callback.bind(flow)], [`${routePrefix}/finish`, flow.finish.bind(flow)],
    ] as const
    for (const [path, handler] of routes) {
      webCtx.effect(() => webCtx.webServer.register({
        kind: 'exact', path,
        handler: async (request, response) => {
          response.setHeader('cache-control', 'no-store')
          response.setHeader('referrer-policy', 'no-referrer')
          response.setHeader('x-content-type-options', 'nosniff')
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' }).end()
            return
          }
          if (path !== callbackPath) {
            const rejection = base !== undefined && request.headers.origin !== base.origin
              ? 403 : webCtx.connection.requestRejection(request)
            if (rejection !== undefined) {
              response.writeHead(rejection).end()
              return
            }
          }
          const bodyLimit = path === callbackPath ? maxCallbackBytes : maxFormBytes
          try {
            const form = await postForm(request, bodyLimit)
            if (form === undefined) response.writeHead(400).end()
            else await handler(form, request, response)
          } catch (error: unknown) {
            if (request.destroyed && !request.complete) return
            if (!(error instanceof FormTooLarge)) throw error
            response.writeHead(413).end()
          }
        },
      }), `space-peer-auth: ${path}`)
    }
  })
}

class BrowserSignIn {
  private readonly attempts = new Map<State, Attempt>()
  private readonly admissions = new Map<string, Promise<void>>()
  private readonly lifetime = new AbortController()
  private readonly callbackUrl: string
  private readonly allowLoopback: boolean

  constructor(
    private readonly ctx: Context,
    private readonly config: SpaceSamlConfig,
    private readonly base: URL,
    private readonly equalHashes: typeof import('node:crypto').timingSafeEqual,
  ) {
    this.callbackUrl = new URL(`.${callbackPath}`, base).href
    this.allowLoopback = isSamlLoopback(base.hostname)
  }

  async close(): Promise<void> {
    this.lifetime.abort()
    this.attempts.clear()
    await Promise.allSettled(this.admissions.values())
  }

  status(form: URLSearchParams, _request: IncomingMessage, response: ServerResponse): void {
    const spaceId = readSpaceId(form)
    json(response, { available: spaceId !== undefined && this.trustUrl(spaceId) !== undefined })
  }

  async start(form: URLSearchParams, _request: IncomingMessage, response: ServerResponse): Promise<void> {
    const spaceId = readSpaceId(form)
    const verifier = oneField(form, 'verifier')
    if (spaceId === undefined || verifier === undefined || !encodedNonce.test(verifier)) {
      response.writeHead(400).end()
      return
    }
    const trustUrl = this.trustUrl(spaceId)
    if (trustUrl === undefined) {
      response.writeHead(404).end()
      return
    }
    const now = Date.now()
    for (const [state, attempt] of this.attempts) {
      if (attempt.expiresAt <= now) this.attempts.delete(state)
    }
    if (this.attempts.size >= this.config.maxPendingAttempts || this.lifetime.signal.aborted) {
      response.writeHead(503).end()
      return
    }
    const state = brandString<State>(nonce())
    const browserCookie = nonce()
    const attempt: Attempt = { spaceId, trustUrl, expiresAt: now + this.config.attemptLifetimeMs,
      cookieHash: hash(browserCookie), verifierHash: hash(verifier), phase: { kind: 'preparing' } }
    this.attempts.set(state, attempt)
    try {
      const provider = await createSamlProvider({ metadataUrl: trustUrl, callbackUrl: this.callbackUrl,
        issuer: this.base.href, requestId: `_${nonce()}`, lifetimeMs: this.config.attemptLifetimeMs, allowLoopback: this.allowLoopback },
      AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.config.metadataTimeoutMs)]))
      const url = await provider.authorize(state)
      if (!this.current(state, attempt)) throw new Error('The Space sign-in expired before the identity provider could be reached')
      attempt.phase = { kind: 'awaiting', verify: provider.verify }
      response.setHeader('set-cookie', cookie(state, browserCookie, Math.ceil((attempt.expiresAt - Date.now()) / 1000)))
      json(response, { url })
    } catch (error: unknown) {
      this.attempts.delete(state)
      // Transport errors may carry the metadata URL. Keep credentials, XML and URLs out of failure logs.
      this.logFailure('Could not prepare SAML sign-in for the configured Space identity provider.', error)
      response.writeHead(503).end()
    }
  }

  async callback(form: URLSearchParams, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const state = readState(form, 'RelayState')
    const assertion = oneField(form, 'SAMLResponse')
    const attempt = state === undefined ? undefined : this.attempts.get(state)
    if (state === undefined || assertion === undefined || attempt?.phase.kind !== 'awaiting'
      || !this.current(state, attempt) || !this.matchesCookie(request, state, attempt)) {
      this.returnToBrowser(response, 'failed')
      return
    }
    const verify = attempt.phase.verify
    attempt.phase = { kind: 'checking' }
    try {
      const subject = await verify(assertion)
      if (!this.current(state, attempt)) throw new Error('The Space sign-in expired before the assertion could be verified')
      attempt.phase = { kind: 'verified', subject }
      this.returnToBrowser(response, state)
    } catch (error: unknown) {
      this.attempts.delete(state)
      response.setHeader('set-cookie', cookie(state, '', 0))
      this.logFailure('The configured identity provider response could not be verified for this Space sign-in.', error)
      this.returnToBrowser(response, 'failed')
    }
  }

  async finish(form: URLSearchParams, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const state = readState(form, 'state')
    const spaceId = readSpaceId(form)
    const verifier = oneField(form, 'verifier')
    const attempt = state === undefined ? undefined : this.attempts.get(state)
    if (state === undefined || attempt?.phase.kind !== 'verified' || attempt.spaceId !== spaceId
      || verifier === undefined || !encodedNonce.test(verifier) || !this.equalHashes(hash(verifier), attempt.verifierHash)
      || !this.current(state, attempt) || !this.matchesCookie(request, state, attempt)) {
      response.writeHead(401).end()
      return
    }
    const subject = attempt.phase.subject
    attempt.phase = { kind: 'finishing' }
    response.setHeader('set-cookie', cookie(state, '', 0))
    const key = JSON.stringify([spaceId, subject])
    const admission = (this.admissions.get(key) ?? Promise.resolve()).then(async () => {
      if (!this.current(state, attempt)) throw new Error('The Space sign-in expired before membership admission')
      const session = await this.ctx.spaceRegistry.admitSaml(spaceId, subject)
      const login = this.ctx.spaceRegistry[resolvePeerLogin](session.token)
      if (login?.spaceId !== spaceId || !login.isCurrent() || !this.current(state, attempt)) {
        throw new Error('The Space no longer grants a member session for this sign-in')
      }
      json(response, { token: session.token, principalId: session.principalId })
    })
    const settled = admission.then(() => undefined, (error: unknown) => {
      this.logFailure('Verified SAML sign-in could not open an active Space membership.', error)
      response.writeHead(401).end()
    })
    this.admissions.set(key, settled)
    try {
      await settled
    } finally {
      this.attempts.delete(state)
      if (this.admissions.get(key) === settled) this.admissions.delete(key)
    }
  }

  private current(state: State, attempt: Attempt): boolean {
    return this.attempts.get(state) === attempt && attempt.expiresAt > Date.now()
      && this.trustUrl(attempt.spaceId) === attempt.trustUrl
  }

  private trustUrl(spaceId: SpaceId): string | undefined {
    const space = this.ctx.spaceRegistry.getSpace(spaceId)
    if (space?.lifecycle !== 'active' || space.archived || !space.settings.samlMetadataUrl) return undefined
    try {
      return trustedSamlUrl(space.settings.samlMetadataUrl, this.allowLoopback).href
    } catch (error: unknown) {
      if (!(error instanceof Error)) throw error
      return undefined
    }
  }

  private returnToBrowser(response: ServerResponse, state: State | 'failed'): void {
    const restart = new URL(this.base)
    restart.searchParams.set('spaceSaml', state)
    // Commit a same-origin document before returning to the Web app, whose Connection cookie is SameSite=Strict.
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      refresh: `0; url=${restart.href}`,
    }).end('<!doctype html><meta charset="utf-8"><title>Cantilune</title>')
  }

  private logFailure(message: string, error: unknown): void {
    this.ctx.logger.warn(message, error instanceof Error ? error.name : typeof error)
  }

  private matchesCookie(request: IncomingMessage, state: State, attempt: Attempt): boolean {
    const prefix = `${cookieName(state)}=`
    const values = request.headers.cookie?.split(';').map(pair => pair.trim()).filter(pair => pair.startsWith(prefix))
    if (values?.length !== 1) return false
    const value = values[0]?.slice(prefix.length)
    return value !== undefined && encodedNonce.test(value) && this.equalHashes(hash(value), attempt.cookieHash)
  }
}

class FormTooLarge extends Error {}

function unavailable(_form: URLSearchParams, _request: IncomingMessage, response: ServerResponse): void {
  json(response, { available: false })
}

async function postForm(request: IncomingMessage, limit: number): Promise<URLSearchParams | undefined> {
  const contentType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  if (contentType !== formContentType) {
    request.resume()
    return undefined
  }
  if (Number(request.headers['content-length']) > limit) {
    request.resume()
    throw new FormTooLarge()
  }
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) throw new TypeError('SAML form input must contain byte chunks')
    bytes += chunk.length
    if (bytes > limit) {
      request.resume()
      throw new FormTooLarge()
    }
    chunks.push(chunk)
  }
  return new URLSearchParams(Buffer.concat(chunks, bytes).toString('utf8'))
}

function json(response: ServerResponse, body: object): void {
  response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body))
}

function nonce(): string {
  return randomBytes(32).toString('base64url')
}

function hash(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function oneField(form: URLSearchParams, name: string): string | undefined {
  const fields = form.getAll(name)
  return fields.length === 1 ? fields[0] : undefined
}

function readState(form: URLSearchParams, field: string): State | undefined {
  const value = oneField(form, field)
  return value !== undefined && encodedNonce.test(value) ? brandString<State>(value) : undefined
}

function readSpaceId(form: URLSearchParams): SpaceId | undefined {
  const value = oneField(form, 'spaceId')
  return value !== undefined && value.length > 0 && value.length <= 128 && !value.includes('\0')
    ? brandString<SpaceId>(value) : undefined
}

function cookieName(state: State): string {
  return `__Host-dsh-saml-${state}`
}

function cookie(state: State, value: string, maxAge: number): string {
  return `${cookieName(state)}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=None`
}
