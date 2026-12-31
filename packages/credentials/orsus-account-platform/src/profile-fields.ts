/** Profile field normalizers shared by the provider sign-in flows. They have no runtime dependencies. */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Normalize a provider-reported email address.
 * @param value - raw address from a provider profile.
 * @returns the trimmed lowercase address, or undefined when absent or malformed.
 */
export function usableEmail(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const email = value.trim().toLowerCase()
  if (email.length > 320 || !EMAIL_PATTERN.test(email)) return undefined
  return email
}

/**
 * Accept a provider avatar link only when it is a bounded HTTPS URL.
 * @param value - raw avatar link from a provider profile.
 * @returns the normalized URL, or undefined when absent, oversized, non-URL, or not HTTPS.
 */
export function httpsPicture(value: string | undefined): string | undefined {
  if (value === undefined || value.length > 2_000) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return undefined
    return url.href
  } catch (_error) {
    // Non-URL avatar strings are discarded so untrusted links never reach the profile.
    return undefined
  }
}

/**
 * Ask Google for a picture that stays sharp on a high-density display; its profile links name a size of 96 pixels.
 * @param url - provider picture link, or an empty string.
 * @returns the same picture at 256 pixels when the link names a square size, otherwise the unchanged link.
 */
export function largerPicture(url: string): string {
  return /^https:\/\/[a-z0-9-]+\.googleusercontent\.com\//u.test(url) ? url.replace(/=s\d+-c$/u, '=s256-c') : url
}
