/** Pure Mastodon account authorization and timeline parsing helpers. */
import type { ParsedFeedItem } from '../types.ts'

const COLLECTION_SCOPES = 'read:accounts read:statuses read:bookmarks'

/** Least-privilege scopes on instances that also support native search. */
export const MASTODON_SCOPES = `${COLLECTION_SCOPES} read:search`

/** Validate and normalize an HTTPS instance origin.
 * @param input - instance origin from the connection form.
 * @returns Canonical HTTPS origin.
 */
export function mastodonOrigin(input: string): string {
  const url = new URL(input)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid Mastodon instance origin')
  return url.origin
}

/** Build application registration form fields.
 * @param clientName - display name for the OAuth application.
 * @param redirectUri - registered redirect URI.
 * @param scopes - read scopes advertised by the instance.
 * @returns Form fields for dynamic registration.
 */
export function mastodonRegistrationFields(clientName: string, redirectUri: string, scopes = MASTODON_SCOPES): URLSearchParams {
  return new URLSearchParams({ client_name: clientName, redirect_uris: redirectUri, scopes })
}

/** Build the authorization URL with an S256 PKCE challenge.
 * @param origin - validated Mastodon instance origin.
 * @param clientId - registered application ID.
 * @param redirectUri - registered redirect URI.
 * @param state - opaque attempt identifier.
 * @param challenge - S256 PKCE challenge.
 * @param scopes - read scopes advertised by the instance.
 * @returns Instance authorization URL.
 */
export function mastodonAuthorizeUrl(origin: string, clientId: string, redirectUri: string, state: string, challenge: string,
  scopes = MASTODON_SCOPES): URL {
  const url = new URL('/oauth/authorize', mastodonOrigin(origin))
  url.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: scopes, state, code_challenge: challenge, code_challenge_method: 'S256' }).toString()
  return url
}

/** Build authorization-code exchange fields.
 * @param clientId - registered application ID.
 * @param clientSecret - registered application secret.
 * @param redirectUri - registered redirect URI.
 * @param code - authorization code.
 * @param verifier - original PKCE verifier.
 * @returns Form fields for a single exchange.
 */
export function mastodonTokenFields(
  clientId: string, clientSecret: string, redirectUri: string, code: string, verifier: string,
): URLSearchParams {
  return new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code, code_verifier: verifier })
}

/** Build token revocation fields.
 * @param clientId - registered application ID.
 * @param clientSecret - registered application secret.
 * @param token - user access token.
 * @returns Form fields for revocation.
 */
export function mastodonRevokeFields(clientId: string, clientSecret: string, token: string): URLSearchParams {
  return new URLSearchParams({ client_id: clientId, client_secret: clientSecret, token })
}

/** Resolve a supported Mastodon API endpoint against the validated instance.
 * @param origin - validated Mastodon instance origin.
 * @param endpoint - known operation.
 * @returns Fixed URL on the selected origin.
 */
export function mastodonEndpoint(origin: string, endpoint: 'metadata' | 'registration' | 'token' | 'revoke' | 'verify' | 'home' | 'bookmarks'): URL {
  const paths = { metadata: '/.well-known/oauth-authorization-server', registration: '/api/v1/apps', token: '/oauth/token', revoke: '/oauth/revoke', verify: '/api/v1/accounts/verify_credentials', home: '/api/v1/timelines/home', bookmarks: '/api/v1/bookmarks' }
  return new URL(paths[endpoint], mastodonOrigin(origin))
}

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}
function required(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid Mastodon response')
  return value
}
/** Check that the instance advertises PKCE and the requested scopes.
 * @param value - untrusted OAuth server metadata.
 * @param origin - selected Mastodon origin.
 * @returns The supported collection scopes and the search scope when advertised.
 * @throws When the instance cannot support the account flow.
 */
export function requireMastodonOAuthMetadata(value: unknown, origin: string): string {
  const data = fields(value)
  const scopes: unknown[] = Array.isArray(data.scopes_supported) ? data.scopes_supported : []
  const challenges: unknown[] = Array.isArray(data.code_challenge_methods_supported) ? data.code_challenge_methods_supported : []
  if (typeof data.issuer !== 'string' || mastodonOrigin(data.issuer) !== origin
    || !challenges.includes('S256') || COLLECTION_SCOPES.split(' ').some(scope => !scopes.includes(scope))
    || data.app_registration_endpoint !== mastodonEndpoint(origin, 'registration').href) {
    throw new Error('Unsupported Mastodon OAuth server')
  }
  return scopes.includes('read:search') ? MASTODON_SCOPES : COLLECTION_SCOPES
}

/** Parse application credentials.
 * @param value - untrusted registration JSON.
 * @returns Registered application identity and secret.
 */
export function parseMastodonRegistration(value: unknown): { clientId: string; clientSecret: string } {
  const data = fields(value)
  return { clientId: required(data.client_id), clientSecret: required(data.client_secret) }
}
/** Parse a user token and its granted scopes.
 * @param value - untrusted exchange JSON.
 * @returns Bearer token and its actual scopes.
 */
export function parseMastodonToken(value: unknown): { accessToken: string; scopes: string[] } {
  const data = fields(value)
  if (typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer') throw new Error('Invalid Mastodon token type')
  return { accessToken: required(data.access_token), scopes: required(data.scope).split(/\s+/) }
}
/** Parse the authenticated account ID.
 * @param value - untrusted verified-account JSON.
 * @returns Account ID on the selected instance.
 */
export function parseMastodonAccountId(value: unknown): string { return required(fields(value).id) }

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.slice(0, 4096).replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim() || undefined
}
/** Extract timeline posts with their supplied HTML body, excluding direct and sensitive posts.
 * @param value - untrusted status list.
 * @param visibility - Public reads accept public and unlisted statuses. Owner reads also accept private statuses.
 * @returns Normalized feed items visible in the selected scope.
 */
export function parseMastodonStatuses(value: unknown, visibility: 'owner' | 'public'): readonly ParsedFeedItem[] {
  if (!Array.isArray(value)) throw new Error('Invalid Mastodon statuses')
  return value.flatMap((entry: unknown): ParsedFeedItem[] => {
    const outer = fields(entry)
    const status = outer.reblog ? fields(outer.reblog) : outer
    if ((status.visibility !== 'public' && status.visibility !== 'unlisted' && !(visibility === 'owner' && status.visibility === 'private'))
      || status.sensitive === true || (typeof status.spoiler_text === 'string' && status.spoiler_text.trim())) return []
    const url = typeof status.url === 'string' ? URL.parse(status.url) : null
    if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return []
    const preview = text(status.content)
    const title = preview ?? url.href
    const publishedAt = typeof status.created_at === 'string' ? status.created_at : undefined
    return [{ id: url.href, url: url.href, title, ...(publishedAt && { publishedAt }),
      ...(preview && typeof status.content === 'string' && { content: { text: status.content, format: 'html' } }),
    }]
  })
}
