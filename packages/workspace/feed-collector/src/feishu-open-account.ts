/** Owner-local Feishu OpenAPI consent for authorized Base and Docx resources. */
import { randomBytes } from 'node:crypto'
import { credentialKey, type CredentialProvider } from '@moonweaveai/cantilune-credentials'
import { z } from 'zod'
import { accountHttpError, FeedAccountError } from './account-errors.ts'
import { boundedFeedResponse } from './bounded-fetch.ts'
import type { feishuWorkspaceSelection } from './feishu-selection.ts'
import { feishuWorkspaceAccess, feishuWorkspaceScope, feishuWorkspaceScopes, readFeishuWorkspace } from './feishu-workspace-feed.ts'
import type { FeedAccountFailureCode, FeedAccountResult, IssuerAuthorization, IssuerCompletionResult, IssuerConnection, ParsedFeedItem } from './types.ts'

const KEY = credentialKey('feed-collector', 'feishu-workspace')
const ACCOUNTS = 'https://accounts.feishu.cn'
const OPEN = 'https://open.feishu.cn'
const DEVICE_TOKEN = ACCOUNTS + '/oauth/v3/token'
const MAX_BYTES = 2_097_152
const TOKEN = /^[!-~]{1,16384}$/
const OPEN_ID = /^ou_[A-Za-z0-9_-]{8,96}$/
const APP_ID = /^cli_[A-Za-z0-9_-]{8,96}$/
const STATE = /^feishu\.local-[A-Za-z0-9_-]{43}$/
const allowedScopes = new Set<string>(feishuWorkspaceScopes)

const appSchema = z.object({ id: z.string().regex(APP_ID), secret: z.string().regex(TOKEN) })
const identitySchema = z.object({ id: z.string().regex(OPEN_ID), name: z.string().min(1).max(128) })
const grantSchema = z.object({
  identity: identitySchema,
  revision: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  access: z.string().regex(TOKEN),
  expiresAt: z.number().int().positive(),
  refresh: z.string().regex(TOKEN).optional(),
  refreshExpiresAt: z.number().int().positive().optional(),
  scopes: z.array(z.string().refine(scope => allowedScopes.has(scope))).max(feishuWorkspaceScopes.length),
})
const storedSchema = z.object({ version: z.literal(1), app: appSchema, grant: grantSchema.optional() })
const authorizationSchema = z.object({
  device_code: z.string().regex(TOKEN), verification_uri_complete: z.url(),
  user_code: z.string().min(1).max(128), expires_in: z.number().int().positive().max(3600),
  interval: z.number().int().min(1).max(60).default(5),
})
const tokenSchema = z.object({
  access_token: z.string().regex(TOKEN), token_type: z.string().toLowerCase().refine(type => type === 'bearer'),
  scope: z.string().max(1024).optional(), expires_in: z.number().int().positive().max(86400),
  refresh_token: z.string().regex(TOKEN).optional(), refresh_token_expires_in: z.number().int().positive().max(90 * 86400).optional(),
})
const profileSchema = z.object({ open_id: z.string().regex(OPEN_ID), name: z.string().trim().min(1).max(128) })
const errorSchema = z.object({ error: z.string().optional(), code: z.number().optional(), msg: z.string().optional() })
const dataSchema = z.object({ code: z.literal(0), data: z.unknown() })

type App = z.infer<typeof appSchema>
type Grant = z.infer<typeof grantSchema>
type Stored = z.infer<typeof storedSchema>
type Selection = NonNullable<ReturnType<typeof feishuWorkspaceSelection>>
type Register = typeof import('@larksuiteoapi/node-sdk')['registerApp']

interface Registration {
  kind: 'registration'
  view: IssuerAuthorization
  signal: AbortSignal
  cancel: AbortController
  registration?: FeedAccountResult<App>
}

interface Device {
  kind: 'device'
  view: IssuerAuthorization
  signal: AbortSignal
  cancel: AbortController
  app: App
  previous?: string
  code: string
  next: number
  interval: number
}

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) throw new FeedAccountError('protocol')
  return result.data
}

function failure(error: unknown): FeedAccountResult<never> {
  return { ok: false, code: error instanceof FeedAccountError ? error.code : 'unavailable' }
}

function registrationFailure(error: unknown): FeedAccountFailureCode {
  if (error instanceof FeedAccountError) return error.code
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  return code === 'access_denied' ? 'denied' : code === 'abort' || code === 'expired_token' ? 'expired' : 'unavailable'
}

function deviceError(error: string): FeedAccountFailureCode {
  if (error === 'access_denied' || error === 'invalid_scope') return 'denied'
  if (error === 'invalid_grant' || error === 'expired_token' || error === 'invalid_token') return 'reconnect-required'
  if (error === 'authorization_pending' || error === 'slow_down') return 'pending'
  return 'unavailable'
}

function parsedUrl(input: string, origin: string, path: string): URL {
  const url = URL.parse(input)
  if (!url || url.origin !== origin || url.pathname !== path || url.username || url.password || url.hash) throw new FeedAccountError('protocol')
  return url
}

function appMatches(left: App, right: App): boolean {
  return left.id === right.id && left.secret === right.secret
}

function active(grant: Grant): boolean {
  const now = Date.now()
  return grant.expiresAt > now || !!grant.refresh && (grant.refreshExpiresAt === undefined || grant.refreshExpiresAt > now)
}

function connection(grant: Grant): IssuerConnection {
  return { provider: 'feishu', account: grant.identity.name, mode: 'workspace', workspaceAccess: feishuWorkspaceAccess(grant.scopes) }
}

async function sdkRegistration(options: Parameters<Register>[0]): ReturnType<Register> {
  const { registerApp } = await import('@larksuiteoapi/node-sdk')
  return registerApp(options)
}

/** Two-stage Feishu consent with per-resource grants, serialized token renewal, and owner-local credentials. */
export class FeishuOpenAccount {
  private pending: Registration | Device | undefined
  private changing = false
  private disconnecting = false
  private refreshing: { revision: string; result: Promise<Grant> } | undefined

  constructor(
    private readonly store: Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>,
    private readonly lifetime: AbortSignal,
    private readonly authorizationTimeoutMs: number,
    private readonly requestTimeoutMs: number,
    private readonly fetchImpl: typeof fetch,
    private readonly register: Register = sdkRegistration,
  ) {}

  /** Classify the browser-safe state identifier for this local authorization.
   * @param state - Authorization attempt identifier from the renderer.
   * @returns Whether the state belongs to the local Feishu flow.
   */
  static uses(state: string): boolean { return STATE.test(state) }

  /** Report the local connection without exposing its app or access credentials.
   * @returns The active account and available read scopes, if connected.
   */
  async connection(): Promise<IssuerConnection | undefined> {
    const grant = (await this.stored())?.grant
    return grant && active(grant) ? connection(grant) : undefined
  }

  /** Resolve an account generation for a permitted selection.
   * @param selection - Exact local workspace selection.
   * @returns Stable authorization generation or null.
   */
  async accountKey(selection: Selection): Promise<string | null> {
    const grant = (await this.stored())?.grant
    return !this.disconnecting && grant && active(grant) && grant.scopes.includes(feishuWorkspaceScope(selection)) ? grant.revision : null
  }

  /** Start the required Feishu app registration or resume with the existing app.
   * @param reconnect - Whether to replace an existing user grant.
   * @returns First browser-safe QR step or a classified failure.
   */
  async begin(reconnect: boolean): Promise<FeedAccountResult<IssuerAuthorization>> {
    if (this.changing) return { ok: false, code: 'busy' }
    this.changing = true
    try {
      const current = await this.stored()
      if (current?.grant && active(current.grant) && !reconnect) return { ok: false, code: 'already-connected' }
      if (this.pending && !this.pending.signal.aborted) return { ok: true, value: this.pending.view }
      const state = 'feishu.local-' + randomBytes(32).toString('base64url')
      this.pending = current
        ? await this.beginDevice(state, current.app, current.grant?.revision)
        : await this.beginRegistration(state)
      return { ok: true, value: this.pending.view }
    } catch (error) {
      return failure(error)
    } finally { this.changing = false }
  }

  /** Poll the current authorized step without exposing device credentials.
   * @param state - State of the owner's active attempt.
   * @returns The next QR step, a completed connection, or a classified failure.
   */
  async finish(state: string): Promise<IssuerCompletionResult> {
    if (this.changing) return { ok: false, code: 'busy' }
    const pending = this.pending
    if (!pending || pending.view.state !== state || pending.signal.aborted) return { ok: false, code: 'expired' }
    this.changing = true
    try {
      if (pending.kind === 'registration') {
        const registered = pending.registration
        if (!registered) return { ok: false, code: 'pending' }
        if (!registered.ok) {
          this.clear()
          return registered
        }
        const saved = await this.stored()
        if (!saved || !appMatches(saved.app, registered.value)) throw new FeedAccountError('storage')
        const next = await this.beginDevice(state, saved.app, saved.grant?.revision)
        this.clear()
        this.pending = next
        return { ok: false, code: 'pending', authorization: next.view }
      }
      if (Date.now() < pending.next) return { ok: false, code: 'pending' }
      pending.next = Date.now() + pending.interval
      const outcome = await this.token(pending.app, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: pending.code,
      }, pending.signal)
      if ('error' in outcome) {
        const code = deviceError(outcome.error)
        if (outcome.error === 'slow_down') {
          pending.interval = Math.min(pending.interval + 5000, 60000)
          pending.next = Date.now() + pending.interval
        }
        if (code !== 'pending') this.clear()
        return { ok: false, code: code === 'reconnect-required' ? 'expired' : code }
      }
      const grant = await this.userGrant(outcome, pending.signal)
      pending.signal.throwIfAborted()
      const saved = await this.modify(current =>
        current && appMatches(current.app, pending.app) && current.grant?.revision === pending.previous
          ? { ...current, grant } : undefined)
      if (saved?.grant?.revision !== grant.revision) throw new FeedAccountError('already-connected')
      this.clear()
      return { ok: true, value: connection(grant) }
    } catch (error) {
      if (error instanceof FeedAccountError && ['denied', 'storage', 'already-connected', 'protocol'].includes(error.code)) this.clear()
      return failure(error)
    } finally { this.changing = false }
  }

  /** Revoke the current user grant and cancel pending local consent.
   * @returns Whether no active local user grant remains.
   */
  async disconnect(): Promise<boolean> {
    if (this.changing) return false
    this.changing = true
    this.disconnecting = true
    try {
      this.clear()
      const saved = await this.modify(async (current) => {
        if (!current?.grant) return undefined
        const { grant, app } = current
        if (active(grant)) {
          const refresh = grant.refresh && (grant.refreshExpiresAt === undefined || grant.refreshExpiresAt > Date.now())
            ? grant.refresh : undefined
          const response = await this.request(ACCOUNTS + '/oauth/v1/revoke', this.lifetime, {
            client_id: app.id, client_secret: app.secret, token: refresh ?? grant.access,
            token_type_hint: refresh ? 'refresh_token' : 'access_token',
          })
          const status = errorSchema.safeParse(response.body)
          if (response.status !== 401 && (response.status >= 400 || status.success && (status.data.error
            || status.data.code))) return undefined
        }
        return { version: 1, app }
      })
      return !saved?.grant
    } catch (error) {
      void error
      return false
    } finally { this.changing = this.disconnecting = false }
  }

  /** Read one selected resource while the same account generation remains current.
   * @param selection - Exact selected workspace resource.
   * @param signal - Calling operation cancellation.
   * @param expectedKey - Account generation chosen for this read.
   * @returns Feed items or null if the selected authorization has changed.
   */
  async read(selection: Selection, signal?: AbortSignal, expectedKey?: string): Promise<readonly ParsedFeedItem[] | null> {
    const stored = await this.stored()
    const grant = stored?.grant
    const scope = feishuWorkspaceScope(selection)
    if (this.isDisconnecting() || !stored || !grant || !active(grant) || !grant.scopes.includes(scope)
      || (expectedKey !== undefined && grant.revision !== expectedKey)) return null
    const cancellation = AbortSignal.any([this.lifetime, AbortSignal.timeout(this.requestTimeoutMs), ...(signal ? [signal] : [])])
    const selectionChanged = new Error('Feishu workspace selection changed')
    let current = await this.activeGrant(grant)
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!current.scopes.includes(scope) || current.revision !== await this.accountKey(selection)) return null
      cancellation.throwIfAborted()
      try {
        const rows = await readFeishuWorkspace(selection, async (path, query) => {
          if (current.revision !== await this.accountKey(selection)) throw selectionChanged
          return this.readApi(path, query, current.access, cancellation)
        })
        const key = await this.accountKey(selection)
        cancellation.throwIfAborted()
        return current.revision === key ? rows : null
      } catch (error) {
        if (error === selectionChanged) return null
        if (!(error instanceof FeedAccountError) || error.code !== 'reconnect-required') throw error
        if (attempt > 0) {
          await this.clearGrant(current)
          throw error
        }
        const latest = await this.stored()
        if (!latest?.grant || latest.grant.revision !== current.revision || this.isDisconnecting()) return null
        current = await this.activeGrant(latest.grant, latest.grant.access === current.access)
      }
    }
    return null
  }

  private clear(): void {
    this.pending?.cancel.abort()
    this.pending = undefined
  }

  private beginRegistration(state: string): Promise<Registration> {
    const cancel = new AbortController()
    const signal = AbortSignal.any([this.lifetime, cancel.signal, AbortSignal.timeout(this.authorizationTimeoutMs)])
    let attempt: Registration | undefined
    return new Promise((resolve, reject) => {
      const onAbort = () => { reject(new FeedAccountError('expired')) }
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
      void this.register({
        source: 'cantilune-feeds', signal, createOnly: true,
        appPreset: { name: 'Cantilune Feeds' },
        addons: { preset: false, scopes: { user: [...feishuWorkspaceScopes] } },
        onQRCodeReady: ({ url, expireIn }) => {
          if (signal.aborted) return
          const consent = parsedUrl(url, OPEN, '/page/launcher')
          const deadline = Date.now() + Math.min(expireIn * 1000, this.authorizationTimeoutMs)
          const view = this.view(state, consent, deadline, 'registration')
          attempt = { kind: 'registration', view, signal, cancel }
          signal.removeEventListener('abort', onAbort)
          resolve(attempt)
        },
      }).then(async (result) => {
        if (!attempt) throw new FeedAccountError('protocol')
        if (result.user_info?.tenant_brand && result.user_info.tenant_brand !== 'feishu') throw new FeedAccountError('denied')
        signal.throwIfAborted()
        const value = parse(appSchema, { id: result.client_id, secret: result.client_secret })
        const saved = await this.modify(current => current || signal.aborted ? undefined : { version: 1, app: value })
        if (!saved || !appMatches(saved.app, value)) throw new FeedAccountError('storage')
        attempt.registration = { ok: true, value }
      }).catch((error: unknown) => {
        const code = registrationFailure(error)
        if (attempt) attempt.registration = { ok: false, code }
        else {
          signal.removeEventListener('abort', onAbort)
          cancel.abort()
          reject(new FeedAccountError(code))
        }
      })
    })
  }

  private async beginDevice(state: string, app: App, previous?: string): Promise<Device> {
    const cancel = new AbortController()
    const signal = AbortSignal.any([this.lifetime, cancel.signal, AbortSignal.timeout(this.authorizationTimeoutMs)])
    const response = await this.request(ACCOUNTS + '/oauth/v1/device_authorization', signal, {
      client_id: app.id, scope: feishuWorkspaceScopes.join(' '),
    }, { authorization: 'Basic ' + Buffer.from(app.id + ':' + app.secret).toString('base64') })
    if (response.status >= 400) throw new FeedAccountError(accountHttpError(response.status))
    const device = parse(authorizationSchema, response.body)
    const url = parsedUrl(device.verification_uri_complete, ACCOUNTS, '/oauth/v1/device/verify')
    if (url.searchParams.get('user_code') !== device.user_code) throw new FeedAccountError('protocol')
    const ttl = Math.min(device.expires_in * 1000, this.authorizationTimeoutMs)
    const consentSignal = AbortSignal.any([signal, AbortSignal.timeout(ttl)])
    const view = this.view(state, url, Date.now() + ttl, 'consent')
    const interval = device.interval * 1000
    return { kind: 'device', view, signal: consentSignal, cancel, app, ...(previous && { previous }),
      code: device.device_code, interval, next: Date.now() + interval }
  }

  private view(state: string, url: URL, deadline: number, stage: 'registration' | 'consent'): IssuerAuthorization {
    return { provider: 'feishu', mode: 'workspace', stage, state, url: url.href, expiresAt: new Date(deadline).toISOString() }
  }

  private async token(app: App, fields: Record<string, string>, signal: AbortSignal) {
    const response = await this.request(DEVICE_TOKEN, signal, { ...fields, client_id: app.id, client_secret: app.secret })
    const errors = errorSchema.safeParse(response.body)
    const code = errors.success ? errors.data.error : undefined
    if (code) return { error: code }
    if (errors.success && [20026, 20037, 20064, 20073].includes(errors.data.code ?? 0)) return { error: 'invalid_grant' }
    if (response.status >= 400) throw new FeedAccountError(accountHttpError(response.status))
    return parse(tokenSchema, response.body)
  }

  private async userGrant(token: z.infer<typeof tokenSchema>, signal: AbortSignal, old?: Grant): Promise<Grant> {
    const scopes = token.scope === undefined && old ? old.scopes : [...new Set((token.scope ?? '').split(/\s+/).filter(Boolean))]
    if (!scopes.some(scope => scope !== 'offline_access') || scopes.some(scope => !allowedScopes.has(scope))) throw new FeedAccountError('denied')
    const profile = parse(profileSchema, await this.readApi('/open-apis/authen/v1/user_info', {}, token.access_token, signal))
    if (old && old.identity.id !== profile.open_id) throw new FeedAccountError('reconnect-required')
    const now = Date.now()
    const refresh = token.refresh_token ?? old?.refresh
    const refreshExpiresAt = token.refresh_token_expires_in ? now + token.refresh_token_expires_in * 1000 : old?.refreshExpiresAt
    return {
      identity: { id: profile.open_id, name: profile.name },
      revision: old?.revision ?? randomBytes(32).toString('base64url'),
      access: token.access_token,
      expiresAt: now + token.expires_in * 1000,
      ...(refresh && { refresh }), ...(refreshExpiresAt && { refreshExpiresAt }), scopes,
    }
  }

  private async activeGrant(grant: Grant, force = false): Promise<Grant> {
    const now = Date.now()
    const refreshable = grant.refresh && (grant.refreshExpiresAt === undefined || grant.refreshExpiresAt > now)
    if (!force && (grant.expiresAt - now > 30_000 || (grant.expiresAt > now && !refreshable))) return grant
    if (this.refreshing?.revision === grant.revision) return this.refreshing.result
    const result = this.renew(grant)
    this.refreshing = { revision: grant.revision, result }
    try { return await result }
    finally { this.releaseRefresh(result) }
  }

  private isDisconnecting(): boolean { return this.disconnecting }

  private releaseRefresh(result: Promise<Grant>): void {
    if (this.refreshing?.result === result) this.refreshing = undefined
  }

  private async renew(old: Grant): Promise<Grant> {
    const saved = await this.modify(async (current) => {
      if (current?.grant?.revision !== old.revision || current.grant.access !== old.access) return undefined
      const { app } = current
      if (!old.refresh || (old.refreshExpiresAt !== undefined && old.refreshExpiresAt <= Date.now())) return { version: 1, app }
      try {
        const token = await this.token(app, { grant_type: 'refresh_token', refresh_token: old.refresh }, this.lifetime)
        if ('error' in token) throw new FeedAccountError(deviceError(token.error))
        return { ...current, grant: await this.userGrant(token, this.lifetime, old) }
      } catch (error) {
        if (error instanceof FeedAccountError && error.code === 'reconnect-required') return { version: 1, app }
        throw error
      }
    })
    if (saved?.grant?.revision !== old.revision) throw new FeedAccountError('reconnect-required')
    return saved.grant
  }

  private async clearGrant(grant: Grant): Promise<void> {
    await this.modify(current => current?.grant?.revision === grant.revision && current.grant.access === grant.access
      ? { version: 1, app: current.app } : undefined)
  }

  private async readApi(path: string, query: Record<string, string>, token: string, signal: AbortSignal): Promise<unknown> {
    const url = new URL(path, OPEN)
    url.search = new URLSearchParams(query).toString()
    const result = await this.request(url.href, signal, undefined, { authorization: 'Bearer ' + token })
    if (result.status >= 400) throw new FeedAccountError(accountHttpError(result.status))
    const meta = errorSchema.safeParse(result.body)
    if (meta.success && meta.data.code && meta.data.code !== 0) {
      if (meta.data.code === 99991400) throw new FeedAccountError('rate-limited')
      if ([99991662, 99991672, 99991673, 99991676, 99991679].includes(meta.data.code)
        || (meta.data.code === 99991668 && /user access token not supported/i.test(meta.data.msg ?? ''))) throw new FeedAccountError('denied')
      if ([99991663, 99991668, 99991677].includes(meta.data.code)) throw new FeedAccountError('reconnect-required')
      throw new FeedAccountError('unavailable')
    }
    return parse(dataSchema, result.body).data
  }

  private async request(url: string, signal: AbortSignal, fields?: Record<string, string>, headers?: Record<string, string>) {
    const cancellation = AbortSignal.any([signal, this.lifetime, AbortSignal.timeout(this.requestTimeoutMs)])
    const response = await this.fetchImpl(url, {
      method: fields ? 'POST' : 'GET', redirect: 'error', signal: cancellation,
      headers: { accept: 'application/json', ...(fields && { 'content-type': 'application/x-www-form-urlencoded' }), ...headers },
      ...(fields && { body: new URLSearchParams(fields) }),
    })
    if (response.status === 429) {
      await response.body?.cancel()
      throw new FeedAccountError('rate-limited')
    }
    const body = response.body
      ? await (await boundedFeedResponse(new Response(response.body), cancellation, MAX_BYTES)).text()
      : ''
    let value: unknown
    try { value = body ? JSON.parse(body) : undefined } catch (error) {
      if (response.ok) throw new FeedAccountError('protocol')
      void error
    }
    return { status: response.status, body: value }
  }

  private async stored(): Promise<Stored | undefined> {
    const current = await this.store.readRecord(KEY)
    if (current === undefined) return undefined
    const stored = current.kind === 'grant' && storedSchema.safeParse(current.payload)
    if (!stored || !stored.success) throw new FeedAccountError('storage')
    return stored.data
  }

  private async modify(update: (current: Stored | undefined) =>
    Stored | undefined | Promise<Stored | undefined>): Promise<Stored | undefined> {
    const record = await this.store.modifyRecord(KEY, async (current) => {
      this.lifetime.throwIfAborted()
      const stored = current ? current.kind === 'grant' && storedSchema.safeParse(current.payload) : undefined
      if (stored === false || (stored && !stored.success)) throw new FeedAccountError('storage')
      const next = await update(stored?.data)
      return next && { kind: 'grant', payload: next }
    })
    return record?.kind === 'grant' ? parse(storedSchema, record.payload) : undefined
  }
}
