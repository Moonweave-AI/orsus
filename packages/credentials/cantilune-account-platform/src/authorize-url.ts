/** Provider authorization pages shared by the Host sign-in and the HTTPS sign-in host. It has no runtime dependencies. */
import type { OAuthProvider } from './oauth.ts'

/**
 * Build one provider authorization page with an S256 PKCE challenge.
 * @param provider - selected provider.
 * @param clientId - registered client identifier.
 * @param redirectUri - callback registered with the provider.
 * @param state - unguessable request binding.
 * @param challenge - S256 PKCE challenge.
 * @returns the page the browser should open.
 */
export function providerAuthorizationUrl(
  provider: OAuthProvider, clientId: string, redirectUri: string, state: string, challenge: string,
): string {
  const url = new URL(authorizeEndpoint(provider))
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (provider === 'google') {
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('scope', 'openid email profile')
    url.searchParams.set('prompt', 'select_account')
  } else if (provider === 'github') {
    url.searchParams.set('scope', 'read:user user:email')
  } else {
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('response_mode', 'form_post')
    url.searchParams.set('scope', 'name email')
  }
  return url.href
}

function authorizeEndpoint(provider: OAuthProvider): string {
  if (provider === 'google') return 'https://accounts.google.com/o/oauth2/v2/auth'
  if (provider === 'github') return 'https://github.com/login/oauth/authorize'
  return 'https://appleid.apple.com/auth/authorize'
}
