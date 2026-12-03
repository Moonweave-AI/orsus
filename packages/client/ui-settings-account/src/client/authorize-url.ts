/** Platform authorization links that carry the active application palette into the login page. */

function isLoopbackAuthPage(url: URL): boolean {
  return url.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && url.pathname === '/auth/authorize'
}

/**
 * Add the resolved application palette to a first-party or Platform authorization link without
 * mutating external OAuth provider URLs such as Google or GitHub.
 * @param authorizeUrl - authorization URL of the current account attempt.
 * @param colorScheme - resolved scheme of the active application theme.
 * @param platformOrigin - Platform origin (or Platform page URL) eligible for the theme parameter.
 * @returns the authorization URL carrying `theme=light` or `theme=dark` for loopback
 * `/auth/authorize` or when its origin matches `platformOrigin`.
 */
export function authorizeUrlWithTheme(
  authorizeUrl: string,
  colorScheme: 'light' | 'dark',
  platformOrigin?: string,
): string {
  const url = new URL(authorizeUrl)
  if (isLoopbackAuthPage(url)) {
    url.searchParams.set('theme', colorScheme)
    return url.href
  }
  if (platformOrigin === undefined || platformOrigin === '') return url.href
  try {
    if (url.origin !== new URL(platformOrigin).origin) return url.href
  } catch {
    return url.href
  }
  url.searchParams.set('theme', colorScheme)
  return url.href
}
