/**
 * Helpers for app definitions: typed operations, the common sign-in methods, and signature checks of deliveries.
 * @module @moonweaveai/orsus-experimental-integrations/define
 */

import { createHmac, timingSafeEqual } from 'node:crypto'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  AppDefinition, AuthField, AuthMethod, AuthValues, LocalText, OAuthEndpoints, OperationDefinition, OutgoingRequest,
} from './types.ts'

/**
 * Write one app definition with a plain id.
 * @param definition - the app; `id` is lowercase letters, digits, and hyphens.
 * @returns the definition with its branded id.
 */
export function defineApp(definition: Omit<AppDefinition, 'id'> & { readonly id: string }): AppDefinition {
  return { ...definition, id: brandString<AppDefinition['id']>(definition.id) }
}

/**
 * Write one operation with its input type inferred from the schema.
 * @param operation - the operation.
 * @returns the same operation, typed for a mixed list.
 */
export function operation<I>(operation: OperationDefinition<I>): OperationDefinition {
  return operation
}

/** Options shared by the token helpers. */
export interface TokenOptions {
  /** Where and how the member creates the token. */
  readonly help: LocalText
  /** Page on the server where the member creates it. */
  readonly helpPath?: string
  /** Permissions the token needs. */
  readonly scopes?: readonly string[]
}

const TOKEN_LABEL: LocalText = { en: 'Access token', zh: '访问令牌' }

function withHeader(request: OutgoingRequest, name: string, value: string): OutgoingRequest {
  return { ...request, headers: { ...request.headers, [name]: value } }
}

/**
 * Sign in with a token that is sent in a header.
 * @param options - help text, and the header when it is not `authorization: Bearer <token>`.
 * @returns the method.
 */
export function tokenAuth(options: TokenOptions & { readonly header?: string; readonly prefix?: string }): AuthMethod {
  const { header = 'authorization', prefix = options.header === undefined ? 'Bearer ' : '', help, helpPath, scopes } = options
  return {
    id: 'token',
    label: TOKEN_LABEL,
    kind: 'fields',
    fields: [{ key: 'token', label: TOKEN_LABEL, kind: 'secret' }],
    help,
    ...helpPath === undefined ? {} : { helpPath },
    ...scopes === undefined ? {} : { scopes },
    authorize: (request, values) => withHeader(request, header, `${prefix}${values['token'] ?? ''}`),
  }
}

/** Fields of {@link basicAuth}; the defaults are a user name and a password. */
export interface BasicOptions {
  /** User field. */
  readonly user?: AuthField
  /** Password field. */
  readonly password?: AuthField
  /** Where and how the member obtains the values. */
  readonly help: LocalText
  /** Page on the server where the member creates an app password. */
  readonly helpPath?: string
}

/**
 * Sign in with HTTP Basic authentication.
 * @param options - fields and help.
 * @returns the method.
 */
export function basicAuth(options: BasicOptions): AuthMethod {
  const user: AuthField = options.user ?? { key: 'user', label: { en: 'User name', zh: '用户名' }, kind: 'text' }
  const password: AuthField = options.password ?? { key: 'password', label: { en: 'App password', zh: '应用密码' }, kind: 'secret' }
  return {
    id: 'password',
    label: { en: 'Password', zh: '密码' },
    kind: 'fields',
    fields: [user, password],
    help: options.help,
    ...options.helpPath === undefined ? {} : { helpPath: options.helpPath },
    authorize: (request, values) => withHeader(
      request, 'authorization', `Basic ${Buffer.from(`${values[user.key] ?? ''}:${values[password.key] ?? ''}`).toString('base64')}`,
    ),
  }
}

/**
 * Connect without signing in, for a server that is open on the member's own network.
 * @returns the method.
 */
export function noAuth(): AuthMethod {
  return { id: 'none', label: { en: 'No sign-in', zh: '无需登录' }, kind: 'none', fields: [], authorize: request => request }
}

/**
 * Sign in on the server's own page with OAuth 2, PKCE, and a client the member registered there.
 * @param options - endpoints, permissions, and help.
 * @returns the method; Orsus keeps the access token fresh.
 */
export function oauth2(options: TokenOptions & { readonly endpoints: OAuthEndpoints; readonly clientSecret?: boolean }): AuthMethod {
  const { endpoints, clientSecret = false, help, helpPath, scopes } = options
  return {
    id: 'oauth',
    label: { en: 'Sign in', zh: '登录' },
    kind: 'oauth2',
    fields: [
      { key: 'clientId', label: { en: 'Client ID', zh: '客户端 ID' }, kind: 'text' },
      ...clientSecret ? [{ key: 'clientSecret', label: { en: 'Client secret', zh: '客户端密钥' }, kind: 'secret' } as const] : [],
    ],
    help,
    oauth: endpoints,
    ...helpPath === undefined ? {} : { helpPath },
    ...scopes === undefined ? {} : { scopes },
    authorize: (request, values) => withHeader(request, 'authorization', `Bearer ${values['accessToken'] ?? ''}`),
  }
}

/**
 * Check a hexadecimal HMAC-SHA256 signature in constant time.
 * @param body - exact body bytes.
 * @param secret - shared secret.
 * @param signature - hexadecimal signature, with or without a `sha256=` prefix.
 * @returns whether it matches; a missing or malformed signature does not.
 */
export function hmacMatches(body: Uint8Array, secret: string, signature: string | undefined): boolean {
  const hex = signature?.replace(/^sha256=/u, '') ?? ''
  if (!/^[0-9a-f]{64}$/iu.test(hex)) return false
  return timingSafeEqual(createHmac('sha256', secret).update(body).digest(), Buffer.from(hex, 'hex'))
}

/**
 * Compare two secrets in constant time.
 * @param expected - stored secret.
 * @param given - value the delivery carried.
 * @returns whether they are equal.
 */
export function secretMatches(expected: string, given: string | undefined): boolean {
  const digest = (value: string): Buffer => createHmac('sha256', 'orsus').update(value).digest()
  return given !== undefined && timingSafeEqual(digest(expected), digest(given))
}

/**
 * Keep a text short enough for a model.
 * @param text - text, or nothing.
 * @param limit - most characters.
 * @returns the text, cut at the limit with an ellipsis; an empty string for nothing.
 */
export function clip(text: string | null | undefined, limit = 4_000): string {
  const value = text ?? ''
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}

/**
 * Require every sign-in value that a method marks as needed.
 * @param method - chosen method.
 * @param values - typed values.
 * @returns the fields that are empty.
 */
export function missingFields(method: AuthMethod, values: AuthValues): readonly AuthField[] {
  return method.fields.filter(field => field.required !== false && (values[field.key] ?? '').trim() === '')
}
