/**
 * The HTTP client of update checks in the app's own process. Node's `fetch` there ignores every proxy, so requests go
 * through Chromium: it follows the system proxy, PAC and SOCKS included, as it is at the time of each request. A proxy
 * named by the environment wins over the system's.
 * @module
 */

/** Chromium proxy settings equivalent to the proxy variables. */
export interface ChromiumProxy {
  readonly proxyRules: string
  readonly proxyBypassRules: string
}

/**
 * Translate proxy variables into Chromium's rules.
 * @param env - process environment.
 * @returns the rules, or `undefined` when no variable names a proxy. A password in a proxy URL is not carried over.
 */
export function environmentProxy(env: Readonly<Record<string, string | undefined>>): ChromiumProxy | undefined {
  const read = (name: string): string | undefined => env[name]?.trim() || env[name.toUpperCase()]?.trim() || undefined
  const rule = (value: string | undefined): string | undefined => {
    if (value === undefined) return undefined
    const url = URL.parse(/^[a-z][a-z\d+.-]*:\/\//iu.test(value) ? value : `http://${value}`)
    if (url === null || url.host === '') return undefined
    if (url.protocol === 'socks4:' || url.protocol === 'socks4a:') return `socks4://${url.host}`
    if (url.protocol === 'socks:' || url.protocol === 'socks5:' || url.protocol === 'socks5h:') return `socks5://${url.host}`
    if (url.protocol === 'http:' || url.protocol === 'https:') return `${url.protocol}//${url.host}`
    return undefined
  }
  const all = read('all_proxy')
  const http = rule(read('http_proxy') ?? all)
  const https = rule(read('https_proxy') ?? all) ?? http
  const rules = [...(http === undefined ? [] : [`http=${http}`]), ...(https === undefined ? [] : [`https=${https}`])]
  if (rules.length === 0) return undefined
  return { proxyRules: rules.join(';'), proxyBypassRules: ['<local>', read('no_proxy')?.replaceAll(' ', '')].filter(Boolean).join(',') }
}
