/**
 * Checks on an egress attachment before its settings reach a container on an internal network.
 * @module @moonweaveai/dsh-experimental-environment-docker/egress
 */

import { isIPv4, isIPv6 } from 'node:net'
import type { EgressAttachment, EgressSeam } from './types.ts'

const PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']
const DNS_VARIABLE = 'CANTILUNE_DNS_SERVER'

/**
 * Narrow a value read from the Cordis service store to an egress gateway.
 * @param value - the `egress` service, or `undefined` when none is mounted.
 * @returns whether `value` has the `attach` method of {@link EgressSeam}.
 */
export function isEgressSeam(value: unknown): value is EgressSeam {
  return typeof value === 'object' && value !== null && 'attach' in value && typeof value.attach === 'function'
}

/** Whether `host` names the machine it is read on: unreachable as a gateway address from inside a container. */
function isSelfAddress(host: string): boolean {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1).toLowerCase() : host.toLowerCase()
  if (bare === 'localhost' || bare.endsWith('.localhost')) return true
  if (isIPv4(bare)) return bare.startsWith('127.') || bare === '0.0.0.0'
  if (isIPv6(bare)) return bare === '::1' || bare === '::' || /^::ffff:(?:127\.|7f[0-9a-f]{2}:)/u.test(bare)
  return false
}

/**
 * Find a proxy, DNS, or gateway address in an attachment that is the container's own loopback.
 * On an `Internal` network the container reaches the Host only through addresses of that network, so
 * `127.0.0.1`, `localhost`, and unspecified addresses never lead to the egress listeners.
 * @param attachment - settings returned by the egress gateway.
 * @returns a description of the first unreachable address, or `undefined` when none was found.
 */
export function unreachableEgressAddress(attachment: EgressAttachment): string | undefined {
  for (const name of PROXY_VARIABLES) {
    const value = attachment.env[name]
    if (value !== undefined && URL.canParse(value) && isSelfAddress(new URL(value).hostname)) return `${name} advertises ${value}`
  }
  const dns = attachment.env[DNS_VARIABLE]
  if (dns !== undefined && isSelfAddress(dns.slice(0, Math.max(dns.lastIndexOf(':'), 0)))) return `${DNS_VARIABLE} advertises ${dns}`
  for (const entry of attachment.extraHosts) {
    const address = entry.slice(entry.indexOf(':') + 1)
    if (isSelfAddress(address)) return `the hosts entry '${entry}' maps to ${address}`
  }
  return undefined
}
