/** The add-local-server form: draft fields, their issues, and the MCP client configuration they build. */

import type { JsonValue } from '@moonweaveai/orsus-util-values'

/** What the person typed in the add-server dialog. */
export interface ConnectorDraft {
  readonly transport: 'stdio' | 'streamable-http'
  readonly serverName: string
  /** Executable of a stdio server. */
  readonly command: string
  /** One argument per line, passed without shell interpolation. */
  readonly args: string
  /** MCP endpoint of a Streamable HTTP server. */
  readonly url: string
  /** Sign in with OAuth instead of static headers. */
  readonly oauth: boolean
  readonly redirectUrl: string
  /** Space-separated scopes; blank lets the server decide. */
  readonly scope: string
}

/** The first problem a draft has, which the dialog names beside the field. */
export type DraftIssue = 'name' | 'command' | 'url' | 'redirect'

/** A blank draft. */
export const BLANK_DRAFT: ConnectorDraft = {
  transport: 'stdio', serverName: '', command: '', args: '', url: '', oauth: false, redirectUrl: '', scope: '',
}

const NAME = /^[A-Za-z0-9_-]{1,32}$/u

function isHttpUrl(text: string): boolean {
  try {
    const { protocol } = new URL(text)
    return protocol === 'https:' || protocol === 'http:'
  } catch (_malformed) {
    return false
  }
}

/**
 * Find what stops a draft from being tested or added.
 * @param draft - the dialog's fields.
 * @returns the first issue, or undefined when the draft builds a configuration.
 */
export function draftIssue(draft: ConnectorDraft): DraftIssue | undefined {
  if (!NAME.test(draft.serverName)) return 'name'
  if (draft.transport === 'stdio') return draft.command.trim() === '' ? 'command' : undefined
  if (!isHttpUrl(draft.url.trim())) return 'url'
  return draft.oauth && !isHttpUrl(draft.redirectUrl.trim()) ? 'redirect' : undefined
}

/**
 * Build the MCP client configuration for a valid draft.
 * @param draft - a draft with no {@link draftIssue}.
 * @returns the plugin configuration; defaults stay with the plugin's schema.
 */
export function draftConfig(draft: ConnectorDraft): Record<string, JsonValue> {
  if (draft.transport === 'stdio') {
    const args = draft.args.split('\n').map(line => line.trim()).filter(line => line !== '')
    return { transport: 'stdio', serverName: draft.serverName, command: draft.command.trim(), ...args.length === 0 ? {} : { args } }
  }
  const scope = draft.scope.trim()
  return {
    transport: 'streamable-http', serverName: draft.serverName, url: draft.url.trim(),
    ...draft.oauth ? { oauth: { redirectUrl: draft.redirectUrl.trim(), ...scope === '' ? {} : { scope } } } : {},
  }
}

/** Host route an MCP server's redirect URL points at; mirrors `MCP_OAUTH_CALLBACK_PATH` of the settings controller. */
export const HOST_OAUTH_CALLBACK_PATH = '/api/mcp.oauth-callback'

/** Broadcast channel the Host callback page posts to; mirrors `MCP_OAUTH_CHANNEL` of the settings controller. */
export const HOST_OAUTH_CHANNEL = 'orsus-mcp-oauth'

/**
 * Build the redirect URL that the Host itself serves.
 * @param origin - the origin this page is served from.
 * @returns the callback address to register with the authorization server.
 */
export function hostCallbackUrl(origin: string): string {
  return `${origin}${HOST_OAUTH_CALLBACK_PATH}`
}

/**
 * Tell whether an authorization request returns the person to this Host's own callback route.
 * @param authorizationUrl - the address the sign-in opens.
 * @param origin - the origin this page is served from.
 * @returns true when no address needs to be pasted back.
 */
export function returnsToHost(authorizationUrl: string, origin: string): boolean {
  try {
    return new URL(authorizationUrl).searchParams.get('redirect_uri')?.split('?')[0] === hostCallbackUrl(origin)
  } catch (_malformed) {
    return false
  }
}

/** The pieces of an authorization callback the Host needs to finish a sign-in. */
export interface OAuthCallback {
  readonly code: string
  readonly state: string
  readonly iss?: string
}

/**
 * Read the callback an authorization server redirected to.
 * @param text - the full redirected URL, or its query string.
 * @returns the code and state, and the issuer when present; undefined when either is missing.
 */
export function parseOAuthCallback(text: string): OAuthCallback | undefined {
  const trimmed = text.trim()
  const query = trimmed.includes('?') ? trimmed.slice(trimmed.indexOf('?') + 1) : trimmed
  const params = new URLSearchParams(query.split('#')[0])
  const code = params.get('code')
  const state = params.get('state')
  if (code === null || code === '' || state === null || state === '') return undefined
  const iss = params.get('iss')
  return { code, state, ...iss === null || iss === '' ? {} : { iss } }
}

/**
 * Fill `{name}` placeholders of a localized sentence.
 * @param text - sentence with `{name}` placeholders.
 * @param values - replacement per placeholder; an unknown placeholder stays as written.
 * @returns the filled sentence.
 */
export function fill(text: string, values: Readonly<Record<string, string | number>>): string {
  return text.replace(/\{(\w+)\}/gu, (whole, name: string) => String(values[name] ?? whole))
}
