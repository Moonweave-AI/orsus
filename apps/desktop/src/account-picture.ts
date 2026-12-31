/** Picture of a sign-in account for the welcome window, whose content policy admits only embedded images. */

const LIMIT = 2_000_000
const WAIT = 8000

/**
 * Load a provider picture without cookies and embed it.
 * @param url - picture address from the account profile.
 * @param load - network access that follows the system proxy.
 * @returns a `data:` address, or null when the picture cannot be reached in time or is not a small bitmap.
 */
export async function embeddedPicture(url: string, load: (url: string, init: RequestInit) => Promise<Response>): Promise<string | null> {
  if (!url.startsWith('https://')) return null
  try {
    const response = await load(url, { credentials: 'omit', signal: AbortSignal.timeout(WAIT) })
    const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
    if (!response.ok || !/^image\/(?:png|jpeg|webp|gif)$/u.test(type)) return null
    const bytes = Buffer.from(await response.arrayBuffer())
    return bytes.byteLength > LIMIT ? null : `data:${type};base64,${bytes.toString('base64')}`
  } catch (_unreachable) {
    // Offline or blocked: the person chooses another picture, and the workspace asks for this one again.
    return null
  }
}
