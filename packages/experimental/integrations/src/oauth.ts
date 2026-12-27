/**
 * OAuth 2 sign-in for `oauth2` methods: authorization code with PKCE (S256), device authorization (RFC 8628),
 * renewal before the access token ends, and revocation (RFC 7009). Client ids come from the member.
 *
 * Tokens go only to an endpoint on the connection's own server, or to the fixed address that the app definition
 * names while the connection uses that fixed server. No message of this file holds a token, code, or secret.
 * @module
 */

import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { IntegrationError, localizedIntegrationError } from './errors.ts'
import { assertServerHost, isUrlProxied, normalizeServer, requestUrl, type HostResolver } from './http.ts'
import type { ConnectionRow, OAuthTokens, SignIn, Vault, VaultRecord } from './internal.ts'
import { integrationsEn, integrationsZh, localText } from './locales.ts'
import type { AppDefinition, AuthMethod, AuthValues, ConnectInput, ConnectionView, IntegrationProblem } from './types.ts'
import type { SignInStart, SignInState } from './views.ts'

/** Path of the redirect route on the Host's own origin. */
export const OAUTH_CALLBACK_PATH = '/api/integrations/oauth-callback'

/** What the sign-in part needs from the Host. */
export interface SignInDeps {
  /**
   * @returns the absolute redirect address, the Host's own origin followed by {@link OAUTH_CALLBACK_PATH}.
   * @throws when the Host serves no HTTP address.
   */
  readonly redirectUri: () => string
  /** Secrets of the connections. */
  readonly vault: Vault
  /** Unix milliseconds. */
  readonly now: () => number
  /** Milliseconds a started sign-in stays valid. */
  readonly flowTtlMs: number
  /** A token that ends within this many milliseconds is renewed before use. */
  readonly refreshBeforeMs: number
  /** Deadline of one request to a sign-in endpoint, in milliseconds. */
  readonly timeoutMs: number
  /** Largest answer of a sign-in endpoint in bytes. */
  readonly maxBytes: number
  /** Receives a failure that does not stop the caller, such as a refused revocation. */
  readonly report: (error: unknown) => void
  /** `fetch` implementation; defaults to the platform's. */
  readonly fetch?: typeof fetch
  /** Optional DNS resolver used before connecting to OAuth endpoints. */
  readonly resolveHost?: HostResolver
  /** Waits between two device-flow questions; defaults to a timer that the signal ends. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** The sign-in part with the language-aware redirect page. */
export interface SignInFlows extends SignIn {
  /**
   * Answer the redirect of the server.
   * @param url - requested address.
   * @param acceptLanguage - `Accept-Language` header of the member's browser.
   * @returns the page to show.
   */
  callback(url: URL, acceptLanguage?: string): Promise<{ readonly status: number; readonly html: string }>
}

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const DEFAULT_DEVICE_INTERVAL_SECONDS = 5
const SLOW_DOWN_SECONDS = 5

const tokenAnswer = z.object({
  access_token: z.string().min(1).optional(),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.union([z.number(), z.string().regex(/^\d+$/u).transform(Number)]).optional(),
  error: z.string().optional(),
})

const deviceAnswer = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().optional(),
  verification_url: z.string().optional(),
  verification_uri_complete: z.string().optional(),
  expires_in: z.number().positive().optional(),
  interval: z.number().positive().optional(),
})

type TokenAnswer = z.infer<typeof tokenAnswer>
type Failure = Extract<SignInState, { status: 'failed' }>
type FinishSignIn = (tokens: OAuthTokens, signal: AbortSignal) => Promise<ConnectionView>

interface Flow {
  readonly expiresAt: number
  readonly controller: AbortController
  readonly scope: string | null
  readonly state?: string
  status: SignInState
}

interface BrowserFlow extends Flow {
  readonly verifier: string
  readonly redirectUri: string
  readonly baseUrl: string
  readonly issuerCheck: string
  readonly exchange: (form: Record<string, string>) => Promise<TokenAnswer>
  readonly finish: FinishSignIn
}

/**
 * Resolve an OAuth endpoint of an app against a connection.
 * @param app - the app.
 * @param baseUrl - server address of the connection.
 * @param endpoint - path relative to the server, or a fixed absolute address of the definition.
 * @returns the absolute address.
 * @throws IntegrationError `INTEGRATION_INVALID_INPUT` when the endpoint is on another server than the connection
 * and the connection does not use the app's fixed server.
 */
export function oauthEndpoint(app: AppDefinition, baseUrl: string, endpoint: string): string {
  if (!/^[a-z][a-z0-9+.-]*:/iu.test(endpoint)) return requestUrl(baseUrl, { path: endpoint })
  const url = URL.canParse(endpoint) ? new URL(endpoint) : undefined
  const base = normalizeServer(baseUrl)
  if (url !== undefined && (url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === '') {
    if (url.origin === new URL(base).origin) return url.toString()
    if (app.server.kind === 'fixed' && base === normalizeServer(app.server.url) && url.protocol === 'https:') return url.toString()
  }
  throw new IntegrationError(
    `${app.name} signs in on an address outside the connected server; connect with an access token instead`,
    'INTEGRATION_INVALID_INPUT',
  )
}

function random(): string {
  return randomBytes(32).toString('base64url')
}

function endpointsOf(method: AuthMethod): NonNullable<AuthMethod['oauth']> {
  if (method.kind !== 'oauth2' || method.oauth === undefined) {
    throw new IntegrationError('This sign-in method has no sign-in page', 'INTEGRATION_APP_INVALID')
  }
  return method.oauth
}

function clientFields(values: AuthValues): Record<string, string> {
  const id = values['clientId']?.trim() ?? ''
  if (id === '') throw new IntegrationError('Enter the client ID of the application you registered on the server', 'INTEGRATION_INVALID_INPUT')
  const secret = values['clientSecret']?.trim() ?? ''
  return { client_id: id, ...secret === '' ? {} : { client_secret: secret } }
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return }
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })
}

function refusal(error: string): Failure {
  if (error === 'expired_token') return { status: 'failed', problem: 'expired', message: localText('error.signInExpired').en }
  if (error === 'access_denied') return { status: 'failed', problem: 'forbidden', message: localText('error.signInDenied').en }
  return { status: 'failed', problem: 'rejected', message: localText('error.signInRefused').en }
}

function failureOf(error: unknown): Failure {
  if (error instanceof IntegrationError) {
    return { status: 'failed', problem: error.problem ?? 'rejected', message: error.message }
  }
  return { status: 'failed', problem: 'bad-answer', message: localText('error.signInIncomplete').en }
}

function page(status: number, key: 'connected' | 'failed' | 'unknown', acceptLanguage: string | undefined): { status: number; html: string } {
  const chinese = /^\s*zh\b/iu.test(acceptLanguage ?? '')
  const dict = chinese ? integrationsZh : integrationsEn
  const bodyKey = key === 'connected' ? 'page.connected' : key === 'failed' ? 'page.failed' : 'page.unknown'
  return {
    status,
    html: `<!doctype html><html lang="${chinese ? 'zh-CN' : 'en'}"><head><meta charset="utf-8">`
      + `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${dict['page.title']}</title></head>`
      + `<body style="font:16px system-ui,sans-serif;margin:3rem auto;max-width:32rem;padding:0 1rem"><p role="status">${dict[bodyKey]}</p></body></html>`,
  }
}

function validIssuer(issuer: string, flow: BrowserFlow): boolean {
  if (!URL.canParse(issuer)) return false
  const issUrl = new URL(issuer)
  if ((issUrl.protocol !== 'https:' && issUrl.protocol !== 'http:') || issUrl.hostname === '') return false
  if (issUrl.username !== '' || issUrl.password !== '' || issUrl.search !== '' || issUrl.hash !== '') return false
  const authorize = new URL(flow.issuerCheck)
  if (issUrl.origin !== authorize.origin) return false
  const base = new URL(flow.baseUrl)
  const minBasePath = authorize.origin === base.origin ? base.pathname.replace(/\/+$/u, '') : ''
  const issPath = issUrl.pathname.replace(/\/+$/u, '')
  const authPath = authorize.pathname.replace(/\/+$/u, '')
  return `${issPath}/`.startsWith(`${minBasePath}/`) && `${authPath}/`.startsWith(`${issPath}/`)
}

/**
 * Build the sign-in part.
 * @param deps - Host facilities.
 * @returns started flows, renewal, and revocation.
 */
export function createSignIn(deps: SignInDeps): SignInFlows {
  const dispatch = deps.fetch ?? fetch
  const sleep = deps.sleep ?? defaultSleep
  const flows = new Map<string, Flow>()
  const byState = new Map<string, string>()
  const renewals = new Map<string, Promise<AuthValues>>()
  const closing = new AbortController()
  const activeScope = (): string | null => deps.vault.scope?.() ?? null

  function assertActiveScope(expected: string | null): void {
    const current = activeScope()
    if (current === 'signed-out') throw localizedIntegrationError('error.signInRequired', 'INTEGRATION_NOT_ALLOWED')
    if (current !== expected) throw localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED')
  }

  /** Send one form to a sign-in endpoint and read the JSON answer. An error answer with JSON is returned, not thrown. */
  async function post(url: string, form: Record<string, string>, signal: AbortSignal): Promise<{ status: number; body: unknown }> {
    const parsedUrl = new URL(url)
    const deadline = AbortSignal.timeout(deps.timeoutMs)
    const combinedSignal = AbortSignal.any([signal, closing.signal, deadline])
    let response: Response
    let text: string
    try {
      if (deps.resolveHost !== undefined || !isUrlProxied(parsedUrl)) {
        await assertServerHost(parsedUrl.hostname, deps.resolveHost, combinedSignal)
      } else {
        normalizeServer(url)
      }
      response = await dispatch(url, {
        method: 'POST',
        headers: { 'accept': 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(),
        redirect: 'manual',
        signal: combinedSignal,
      })
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength
        if (size > deps.maxBytes) throw localizedIntegrationError('error.signInTooLarge', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
        chunks.push(chunk)
      }
      text = Buffer.concat(chunks, size).toString('utf8')
    } catch (error: unknown) {
      if (error instanceof IntegrationError) throw error
      throw localizedIntegrationError('error.signInUnreachable', 'INTEGRATION_FAILED', { problem: 'unreachable' })
    }
    if (response.status >= 300 && response.status < 400) {
      throw new IntegrationError(
        'The sign-in server redirects to another address; enter that address as the server address',
        'INTEGRATION_FAILED',
        { problem: 'rejected', status: response.status },
      )
    }
    if (response.status === 429 || response.status >= 500) {
      throw new IntegrationError(`The sign-in server is not available now (status ${response.status}). Try again later.`, 'INTEGRATION_FAILED', {
        problem: response.status === 429 ? 'rate-limited' : 'server-error', status: response.status,
      })
    }
    if (text === '') return { status: response.status, body: {} }
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch (error: unknown) {
      void error
      throw localizedIntegrationError('error.signInBadAnswer', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status: response.status })
    }
    return { status: response.status, body }
  }

  async function token(url: string, form: Record<string, string>, signal: AbortSignal): Promise<TokenAnswer> {
    const { status, body } = await post(url, form, signal)
    const parsed = tokenAnswer.safeParse(body)
    if (!parsed.success || (parsed.data.error === undefined && (status >= 300 || parsed.data.access_token === undefined))) {
      throw localizedIntegrationError('error.signInBadAnswer', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status })
    }
    return parsed.data
  }

  function tokensOf(answer: TokenAnswer, previousRefresh?: string): OAuthTokens {
    const refreshToken = answer.refresh_token ?? previousRefresh
    return {
      accessToken: answer.access_token ?? '',
      ...refreshToken === undefined ? {} : { refreshToken },
      ...answer.expires_in === undefined ? {} : { expiresAt: deps.now() + answer.expires_in * 1000 },
    }
  }

  const flowAborted = (flow: Flow): boolean => flow.controller.signal.aborted

  async function settle(flow: Flow, answer: TokenAnswer, finish: FinishSignIn): Promise<void> {
    if (answer.error !== undefined) { flow.status = refusal(answer.error); return }
    if (flowAborted(flow)) return
    assertActiveScope(flow.scope)
    const tokens = tokensOf(answer)
    const runSingleArg = finish as (t: OAuthTokens) => Promise<ConnectionView>
    const connection = await (finish.length >= 2 ? finish(tokens, flow.controller.signal) : runSingleArg(tokens))
    if (flowAborted(flow)) return
    flow.status = { status: 'connected', connection }
  }

  function open(id: string, flow: Flow): void {
    const stale = deps.now() - deps.flowTtlMs
    for (const [key, old] of flows) {
      if (old.expiresAt > stale) continue
      old.controller.abort()
      flows.delete(key)
      if (old.state !== undefined) byState.delete(old.state)
    }
    flows.set(id, flow)
  }

  async function poll(flow: Flow, url: string, form: Record<string, string>, interval: number, finish: FinishSignIn): Promise<void> {
    let seconds = interval
    const signal = flow.controller.signal
    for (;;) {
      await sleep(seconds * 1000, signal)
      if (signal.aborted || flow.status.status !== 'waiting') return
      if (deps.now() >= flow.expiresAt) { flow.status = refusal('expired_token'); return }
      if (activeScope() !== flow.scope) {
        flow.status = failureOf(localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED'))
        return
      }
      let answer: TokenAnswer
      try {
        answer = await token(url, form, signal)
      } catch (error: unknown) {
        // A server that is briefly away is asked again until the sign-in expires.
        if (error instanceof IntegrationError && (error.problem === 'unreachable' || error.problem === 'server-error' || error.problem === 'rate-limited')) continue
        throw error
      }
      if (answer.error === 'authorization_pending') continue
      if (answer.error === 'slow_down') { seconds += SLOW_DOWN_SECONDS; continue }
      await settle(flow, answer, finish)
      return
    }
  }

  async function begin(
    app: AppDefinition, method: AuthMethod, input: ConnectInput & { readonly baseUrl: string },
    finish: FinishSignIn,
  ): Promise<SignInStart> {
    const flowScope = activeScope()
    if (flowScope === 'signed-out') throw localizedIntegrationError('error.signInRequired', 'INTEGRATION_NOT_ALLOWED')
    const endpoints = endpointsOf(method)
    const client = clientFields(input.values)
    const normalizedBase = normalizeServer(input.baseUrl)
    const tokenUrl = oauthEndpoint(app, normalizedBase, endpoints.token)
    const scope = method.scopes === undefined || method.scopes.length === 0 ? {} : { scope: method.scopes.join(' ') }
    const id = random()
    const controller = new AbortController()

    if (endpoints.device !== undefined) {
      const deviceUrl = oauthEndpoint(app, normalizedBase, endpoints.device)
      const { status, body } = await post(deviceUrl, { ...client, ...scope }, controller.signal)
      const answer = deviceAnswer.safeParse(body)
      const data = answer.success ? answer.data : undefined
      const address = data?.verification_uri_complete ?? data?.verification_uri ?? data?.verification_url
      if (!answer.success || status >= 300 || address === undefined) {
        throw new IntegrationError(
          'The server did not start the sign-in. Check the client ID and that device sign-in is switched on for the application.',
          'INTEGRATION_FAILED',
          { problem: 'rejected', status },
        )
      }
      const origins = new Set([new URL(deviceUrl).origin, new URL(normalizedBase).origin])
      if (!URL.canParse(address) || !origins.has(new URL(address).origin)) {
        throw new IntegrationError('The server named a sign-in page on another server', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status })
      }
      const lifetime = Math.min(deps.flowTtlMs, (answer.data.expires_in ?? Number.POSITIVE_INFINITY) * 1000)
      const flow: Flow = { expiresAt: deps.now() + lifetime, controller, scope: flowScope, status: { status: 'waiting' } }
      open(id, flow)
      const grant = { ...client, grant_type: DEVICE_GRANT, device_code: answer.data.device_code }
      void poll(flow, tokenUrl, grant, answer.data.interval ?? DEFAULT_DEVICE_INTERVAL_SECONDS, finish)
        .catch((error: unknown) => {
          if (!flow.controller.signal.aborted && flow.status.status === 'waiting') flow.status = failureOf(error)
        })
      return { kind: 'device', flow: id, url: address, code: answer.data.user_code }
    }

    const authorizeEndpoint = oauthEndpoint(app, normalizedBase, endpoints.authorize)
    const authorizeUrl = new URL(authorizeEndpoint)
    const redirectUri = deps.redirectUri()
    const state = random()
    const verifier = random()
    for (const [name, value] of Object.entries({
      response_type: 'code',
      client_id: client['client_id'] ?? '',
      redirect_uri: redirectUri,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...scope,
    })) authorizeUrl.searchParams.set(name, value)
    const flow: BrowserFlow = {
      expiresAt: deps.now() + deps.flowTtlMs,
      controller,
      scope: flowScope,
      state,
      status: { status: 'waiting' },
      verifier,
      redirectUri,
      baseUrl: normalizedBase,
      issuerCheck: authorizeEndpoint,
      exchange: form => token(tokenUrl, { ...client, ...form }, controller.signal),
      finish,
    }
    open(id, flow)
    byState.set(state, id)
    return { kind: 'browser', flow: id, url: authorizeUrl.toString() }
  }

  async function callback(url: URL, acceptLanguage?: string): Promise<{ status: number; html: string }> {
    const state = url.searchParams.get('state') ?? ''
    const id = byState.get(state)
    // The state is good for one request, whatever that request carries.
    byState.delete(state)
    const flow = id === undefined ? undefined : flows.get(id) as BrowserFlow | undefined
    if (flow === undefined || flow.status.status !== 'waiting') return page(400, 'unknown', acceptLanguage)
    if (deps.now() >= flow.expiresAt) {
      flow.status = refusal('expired_token')
      return page(400, 'unknown', acceptLanguage)
    }
    if (activeScope() !== flow.scope) {
      flow.status = failureOf(localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED'))
      return page(400, 'failed', acceptLanguage)
    }
    const issuer = url.searchParams.get('iss')
    // RFC 9207 issuer verification: origin and base path must match the authorization server.
    if (issuer !== null && !validIssuer(issuer, flow)) {
      flow.status = { status: 'failed', problem: 'rejected', message: localText('error.signInWrongIssuer').en }
      return page(400, 'failed', acceptLanguage)
    }
    const refused = url.searchParams.get('error')
    const code = url.searchParams.get('code') ?? ''
    if (refused !== null || code === '') {
      flow.status = refusal(refused ?? 'invalid_request')
      return page(400, 'failed', acceptLanguage)
    }
    try {
      await settle(flow, await flow.exchange({ grant_type: 'authorization_code', code, redirect_uri: flow.redirectUri, code_verifier: flow.verifier }), flow.finish)
    } catch (error: unknown) {
      if (!flow.controller.signal.aborted) flow.status = failureOf(error)
    }
    return settled(flow) ? page(200, 'connected', acceptLanguage) : page(400, 'failed', acceptLanguage)
  }

  function settled(flow: Flow): boolean {
    return flow.status.status === 'connected'
  }

  function fresh(row: ConnectionRow, app: AppDefinition, method: AuthMethod): Promise<AuthValues> {
    const scope = activeScope()
    if (scope === 'signed-out') return Promise.reject(localizedIntegrationError('error.signInRequired', 'INTEGRATION_NOT_ALLOWED'))
    if (row.principalScope !== undefined && row.principalScope !== scope) {
      return Promise.reject(localizedIntegrationError('error.accountChanged', 'INTEGRATION_NOT_ALLOWED'))
    }
    const key = `${scope ?? ''}\0${row.id}`
    const running = renewals.get(key)
    if (running !== undefined) return running
    const work = renew(row, app, method, scope).finally(() => { renewals.delete(key) })
    renewals.set(key, work)
    return work
  }

  const signedOut = (): IntegrationError => new IntegrationError(
    'The sign-in is no longer valid. Sign in again on the Plugins page.', 'INTEGRATION_FAILED', { problem: 'signed-out' },
  )

  const valuesOf = (record: VaultRecord): AuthValues => ({ ...record.values, accessToken: record.tokens?.accessToken ?? '' })

  const due = (tokens: OAuthTokens): boolean => tokens.expiresAt !== undefined && tokens.expiresAt - deps.now() <= deps.refreshBeforeMs

  async function renew(row: ConnectionRow, app: AppDefinition, method: AuthMethod, expectedScope: string | null): Promise<AuthValues> {
    assertActiveScope(expectedScope)
    const record = await deps.vault.read(row.id)
    assertActiveScope(expectedScope)
    if (record?.tokens === undefined) throw signedOut()
    if (!due(record.tokens)) return valuesOf(record)
    const endpoint = oauthEndpoint(app, row.baseUrl, endpointsOf(method).token)
    try {
      const stored = await deps.vault.modify(row.id, async (current) => {
        assertActiveScope(expectedScope)
        const tokens = current?.tokens
        if (current === undefined || tokens === undefined) throw signedOut()
        // Another process may have renewed while this one waited for the lock.
        if (!due(tokens)) return current
        if (tokens.refreshToken === undefined) {
          if ((tokens.expiresAt ?? 0) > deps.now()) return current
          throw signedOut()
        }
        const answer = await token(
          endpoint,
          { ...clientFields(current.values), grant_type: 'refresh_token', refresh_token: tokens.refreshToken },
          closing.signal,
        )
        assertActiveScope(expectedScope)
        if (answer.error !== undefined) throw signedOut()
        return { ...current, tokens: tokensOf(answer, tokens.refreshToken) }
      }, expectedScope)
      return valuesOf(stored)
    } catch (error: unknown) {
      const scopeMismatch = error instanceof IntegrationError && error.code === 'INTEGRATION_NOT_ALLOWED'
      const revoked = error instanceof IntegrationError && error.problem === 'signed-out'
      // Keep using an unexpired token across transient server errors, unless revoked or the account changed.
      if (scopeMismatch || revoked || (record.tokens.expiresAt ?? 0) <= deps.now()) throw error
      deps.report(error)
      return valuesOf(record)
    }
  }

  async function revoke(row: ConnectionRow, app: AppDefinition, method: AuthMethod, record: VaultRecord): Promise<void> {
    const endpoint = method.oauth?.revoke
    if (endpoint === undefined || record.tokens === undefined) return
    try {
      const url = oauthEndpoint(app, row.baseUrl, endpoint)
      const client = clientFields(record.values)
      // The refresh token first: revoking it ends the grant on most servers.
      const tokens = [
        ...record.tokens.refreshToken === undefined ? [] : [[record.tokens.refreshToken, 'refresh_token']],
        [record.tokens.accessToken, 'access_token'],
      ]
      for (const [value = '', hint = ''] of tokens) {
        const { status } = await post(url, { ...client, token: value, token_type_hint: hint }, closing.signal)
        if (status >= 300) {
          throw new IntegrationError(
            `The server did not withdraw the sign-in (status ${status}). Remove it in the account settings of the server.`,
            'INTEGRATION_FAILED',
            { problem: 'rejected', status },
          )
        }
      }
    } catch (error: unknown) {
      deps.report(error)
    }
  }

  return {
    begin,
    state(id) {
      const flow = flows.get(id)
      if (flow === undefined) return refusal('expired_token')
      if (flow.status.status === 'waiting' && deps.now() >= flow.expiresAt) {
        flow.status = refusal('expired_token')
        flow.controller.abort()
        if (flow.state !== undefined) byState.delete(flow.state)
      }
      return flow.status
    },
    cancel(id) {
      const flow = flows.get(id)
      if (flow === undefined || flow.status.status !== 'waiting') return
      flow.status = {
        status: 'failed',
        problem: 'cancelled' satisfies IntegrationProblem | 'cancelled' | 'expired',
        message: localText('error.signInCancelled').en,
      }
      flow.controller.abort()
      if (flow.state !== undefined) byState.delete(flow.state)
    },
    callback,
    fresh,
    revoke,
    close() {
      closing.abort()
      for (const flow of flows.values()) flow.controller.abort()
      flows.clear()
      byState.clear()
    },
  }
}
