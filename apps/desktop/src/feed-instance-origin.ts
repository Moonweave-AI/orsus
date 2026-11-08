/** Canonical instance input shared by the browser controller and its worker. */
import { isIP } from 'node:net'

/**
 * Parse an exact HTTPS hostname origin for a registered instance adapter.
 * @param value - User-selected instance origin.
 * @returns The canonical origin, or undefined for paths, credentials, ports, and local names.
 */
export function feedInstanceOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return
  const input = value.trim()
  if (!/^https:\/\/[^\s:/?#\\@]+\/?$/iu.test(input) || !URL.canParse(input)) return
  const url = new URL(input)
  const hostname = url.hostname
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash
    || !hostname.includes('.') || hostname.endsWith('.') || isIP(hostname) || hostname.startsWith('[')
    || /\.(?:localhost|local|localdomain|lan|internal)$/u.test(hostname)) return
  return url.origin
}
