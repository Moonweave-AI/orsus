/**
 * Read operating-system HTTP/HTTPS proxy settings as a fallback when no proxy environment variable is set.
 * @module @moonweaveai/orsus-http-proxy/system-proxy
 */

import { execFileSync } from 'node:child_process'

/** Subprocess runner used to query OS proxy configuration; replaceable in unit tests. */
export type SystemProxyExec = (file: string, args: readonly string[]) => string

function defaultExec(file: string, args: readonly string[]): string {
  return execFileSync(file, args, {
    encoding: 'utf8',
    timeout: 1500,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

function formatProxyUrl(host: string, port?: string): string | undefined {
  const trimmedHost = host.trim()
  if (trimmedHost === '') return undefined
  if (/^https?:\/\//i.test(trimmedHost)) return URL.canParse(trimmedHost) ? trimmedHost : undefined
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmedHost)) return undefined
  const trimmedPort = port?.trim() ?? ''
  const candidate = trimmedPort !== '' && /^\d+$/.test(trimmedPort)
    ? `http://${trimmedHost.includes(':') && !trimmedHost.startsWith('[') ? `[${trimmedHost}]` : trimmedHost}:${trimmedPort}`
    : `http://${trimmedHost}`
  return URL.canParse(candidate) ? candidate : undefined
}

function normalizeNoProxyEntries(rawEntries: readonly string[]): string | undefined {
  const cleaned: string[] = []
  const seen = new Set<string>()
  for (const raw of rawEntries) {
    const entry = raw.trim()
    if (entry === '' || entry.includes('/') || entry.startsWith('<')) continue
    const normalized = entry.startsWith('*.') ? entry.slice(1) : entry
    if (normalized === '' || seen.has(normalized.toLowerCase())) continue
    seen.add(normalized.toLowerCase())
    cleaned.push(normalized)
  }
  return cleaned.length > 0 ? cleaned.join(',') : undefined
}

function parseDarwinScutilProxy(output: string, strict: boolean): Readonly<Record<string, string>> {
  const scalars = new Map<string, string>()
  const exceptions: string[] = []
  let inExceptions = false

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    if (inExceptions) {
      if (line === '}') {
        inExceptions = false
        continue
      }
      const match = /^\d+\s*:\s*(.+)$/.exec(line)
      if (match?.[1] !== undefined) exceptions.push(match[1].trim())
      continue
    }
    if (/^ExceptionsList\s*:\s*<array>\s*\{$/.test(line)) {
      inExceptions = true
      continue
    }
    const kv = /^([A-Za-z0-9_]+)\s*:\s*(.+)$/.exec(line)
    if (kv?.[1] !== undefined && kv[2] !== undefined) {
      scalars.set(kv[1], kv[2].trim())
    }
  }

  if (strict) {
    if (!/^<dictionary>\s*\{[\s\S]*\}$/u.test(output.trim())) throw new Error('Missing system proxy settings')
    for (const scheme of ['HTTP', 'HTTPS']) {
      if (scalars.get(scheme + 'Enable') !== '1') continue
      const port = Number(scalars.get(scheme + 'Port'))
      if (!scalars.get(scheme + 'Proxy') || !Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error('Incomplete proxy address')
      }
    }
  }
  const result: Record<string, string> = {}
  if (scalars.get('HTTPEnable') === '1') {
    const url = formatProxyUrl(scalars.get('HTTPProxy') ?? '', scalars.get('HTTPPort'))
    if (url !== undefined) result['HTTP_PROXY'] = url
  }
  if (scalars.get('HTTPSEnable') === '1') {
    const url = formatProxyUrl(scalars.get('HTTPSProxy') ?? '', scalars.get('HTTPSPort'))
    if (url !== undefined) result['HTTPS_PROXY'] = url
  }
  if (result['HTTP_PROXY'] === undefined && result['HTTPS_PROXY'] === undefined) return {}
  const noProxy = normalizeNoProxyEntries(exceptions)
  if (noProxy !== undefined) result['NO_PROXY'] = noProxy
  return result
}

function parseWin32RegProxy(output: string): Readonly<Record<string, string>> {
  let enabled = false
  let server = ''
  let override = ''

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    const enableMatch = /^ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)$/i.exec(line)
    if (enableMatch?.[1] !== undefined) {
      enabled = Number.parseInt(enableMatch[1], 16) === 1
      continue
    }
    const serverMatch = /^ProxyServer\s+REG_SZ\s+(.+)$/i.exec(line)
    if (serverMatch?.[1] !== undefined) {
      server = serverMatch[1].trim()
      continue
    }
    const overrideMatch = /^ProxyOverride\s+REG_SZ\s+(.+)$/i.exec(line)
    if (overrideMatch?.[1] !== undefined) {
      override = overrideMatch[1].trim()
    }
  }

  if (!enabled || server === '') return {}

  const result: Record<string, string> = {}
  if (server.includes('=')) {
    for (const part of server.split(';')) {
      const idx = part.indexOf('=')
      if (idx <= 0) continue
      const scheme = part.slice(0, idx).trim().toLowerCase()
      const target = formatProxyUrl(part.slice(idx + 1))
      if (target === undefined) continue
      if (scheme === 'http') result['HTTP_PROXY'] = target
      else if (scheme === 'https') result['HTTPS_PROXY'] = target
    }
  } else {
    const target = formatProxyUrl(server)
    if (target !== undefined) {
      result['HTTP_PROXY'] = target
      result['HTTPS_PROXY'] = target
    }
  }

  if (result['HTTP_PROXY'] === undefined && result['HTTPS_PROXY'] === undefined) return {}
  const noProxy = normalizeNoProxyEntries(override.split(';'))
  if (noProxy !== undefined) result['NO_PROXY'] = noProxy
  return result
}

function unquoteGSettingsString(raw: string): string {
  const trimmed = raw.trim()
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function parseGSettingsArray(raw: string): readonly string[] {
  const trimmed = raw.trim()
  const bracketStart = trimmed.indexOf('[')
  const bracketEnd = trimmed.lastIndexOf(']')
  if (bracketStart === -1 || bracketEnd <= bracketStart) return []
  return trimmed
    .slice(bracketStart + 1, bracketEnd)
    .split(',')
    .map(item => unquoteGSettingsString(item))
    .filter(item => item !== '')
}

function parseLinuxGSettingsProxy(output: string): Readonly<Record<string, string>> {
  let mode = ''
  let httpHost = ''
  let httpPort = ''
  let httpsHost = ''
  let httpsPort = ''
  let ignoreHosts: readonly string[] = []

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    const match = /^([a-z0-9.-]+)\s+([a-z0-9-]+)\s+(.+)$/i.exec(line)
    if (match === null) continue
    const schema = match[1]
    const key = match[2]
    const value = match[3] ?? ''
    if (schema === 'org.gnome.system.proxy') {
      if (key === 'mode') mode = unquoteGSettingsString(value).toLowerCase()
      else if (key === 'ignore-hosts') ignoreHosts = parseGSettingsArray(value)
    } else if (schema === 'org.gnome.system.proxy.http') {
      if (key === 'host') httpHost = unquoteGSettingsString(value)
      else if (key === 'port') httpPort = value.trim()
    } else if (schema === 'org.gnome.system.proxy.https') {
      if (key === 'host') httpsHost = unquoteGSettingsString(value)
      else if (key === 'port') httpsPort = value.trim()
    }
  }

  if (mode !== 'manual') return {}
  const result: Record<string, string> = {}
  const httpUrl = httpHost !== '' && httpPort !== '0' ? formatProxyUrl(httpHost, httpPort) : undefined
  if (httpUrl !== undefined) result['HTTP_PROXY'] = httpUrl
  const httpsUrl = httpsHost !== '' && httpsPort !== '0' ? formatProxyUrl(httpsHost, httpsPort) : undefined
  if (httpsUrl !== undefined) result['HTTPS_PROXY'] = httpsUrl
  if (result['HTTP_PROXY'] === undefined && result['HTTPS_PROXY'] === undefined) return {}
  const noProxy = normalizeNoProxyEntries(ignoreHosts)
  if (noProxy !== undefined) result['NO_PROXY'] = noProxy
  return result
}

/**
 * Inspect operating-system proxy settings and return equivalent `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` entries.
 * Returns an empty object when no OS HTTP/HTTPS proxy is enabled or when the platform utility is unavailable.
 * @param platform - target operating system; defaults to `process.platform`.
 * @param exec - subprocess reader override for deterministic testing.
 * @returns resolved proxy environment variables from the OS configuration.
 */
export function detectSystemProxyEnv(
  platform: NodeJS.Platform = process.platform,
  exec: SystemProxyExec = defaultExec,
): Readonly<Record<string, string>> {
  try {
    if (platform === 'darwin') {
      return parseDarwinScutilProxy(exec('/usr/sbin/scutil', ['--proxy']), false)
    }
    if (platform === 'win32') {
      return parseWin32RegProxy(exec('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings']))
    }
    if (platform === 'linux') {
      return parseLinuxGSettingsProxy(exec('gsettings', ['list-recursively', 'org.gnome.system.proxy']))
    }
    return {}
  } catch (_systemProxyError: unknown) {
    // Missing or inaccessible OS proxy utilities fall back silently to direct connections.
    return {}
  }
}

/** SOCKS and auto-configuration settings, which the HTTP parsers above do not read. */
interface SystemExtras {
  /** `socks5h://` URL of the enabled SOCKS proxy. */
  readonly socks?: string
  /** Address of the enabled proxy auto-configuration (PAC) file. */
  readonly pac?: string
  /** Exceptions list configured beside them. */
  readonly noProxy?: string
}

function socksUrl(host: string | undefined, port: string | undefined): string | undefined {
  const url = formatProxyUrl(host ?? '', port)
  return url === undefined || port === '0' ? undefined : url.replace(/^https?:/i, 'socks5h:')
}

function extras(socks: string | undefined, pac: string | undefined, exceptions: readonly string[]): SystemExtras {
  const noProxy = normalizeNoProxyEntries(exceptions)
  return {
    ...(socks === undefined ? {} : { socks }),
    ...(pac === undefined || pac === '' ? {} : { pac }),
    ...(noProxy === undefined ? {} : { noProxy }),
  }
}

function darwinExtras(output: string): SystemExtras {
  const value = (key: string): string | undefined =>
    new RegExp(`^[ \\t]*${key}[ \\t]*:[ \\t]*(\\S[^\\r\\n]*?)?[ \\t]*$`, 'mu').exec(output)?.[1]
  const list = /ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/u.exec(output)?.[1] ?? ''
  return extras(
    value('SOCKSEnable') === '1' ? socksUrl(value('SOCKSProxy'), value('SOCKSPort')) : undefined,
    value('ProxyAutoConfigEnable') === '1' ? value('ProxyAutoConfigURLString') ?? 'unknown' : undefined,
    [...list.matchAll(/^[ \t]*\d+[ \t]*:[ \t]*(\S[^\r\n]*?)[ \t]*$/gmu)].map(match => match[1] ?? ''),
  )
}

function win32Extras(output: string): SystemExtras {
  const value = (key: string): string | undefined =>
    new RegExp(`^[ \\t]*${key}[ \\t]+REG_(?:SZ|DWORD)[ \\t]+([^\\s\\r\\n][^\\r\\n]*?)[ \\t]*$`, 'imu').exec(output)?.[1]
  const enabled = Number(value('ProxyEnable') ?? '0') === 1
  const server = value('ProxyServer') ?? ''
  const rawSocks = enabled
    ? (/(?:^|;)[ \t]*socks=(?:socks5?h?:\/\/)?([^;\r\n]+)/iu.exec(server)?.[1]
      ?? /^[ \t]*socks5?h?:\/\/([^;\r\n]+)/iu.exec(server)?.[1])?.trim()
    : undefined
  const candidateSocks = rawSocks === undefined ? undefined : `socks5h://${rawSocks.replace(/\/+$/u, '')}`
  return extras(
    candidateSocks !== undefined && URL.canParse(candidateSocks) ? candidateSocks : undefined,
    value('AutoConfigURL'),
    (value('ProxyOverride') ?? '').split(';'),
  )
}

function linuxExtras(output: string): SystemExtras {
  const value = (schema: string, key: string): string | undefined => {
    const found = new RegExp(`^${schema.replaceAll('.', '\\.')}[ \\t]+${key}[ \\t]+([^\\s\\r\\n][^\\r\\n]*?)[ \\t]*$`, 'mu').exec(output)?.[1]
    return found === undefined ? undefined : unquoteGSettingsString(found)
  }
  const mode = value('org.gnome.system.proxy', 'mode')
  return extras(
    mode === 'manual' ? socksUrl(value('org.gnome.system.proxy.socks', 'host'), value('org.gnome.system.proxy.socks', 'port')) : undefined,
    mode === 'auto' ? value('org.gnome.system.proxy', 'autoconfig-url') : undefined,
    parseGSettingsArray(value('org.gnome.system.proxy', 'ignore-hosts') ?? ''),
  )
}

/**
 * Every route one system settings query names, for a caller that can also speak SOCKS5: the HTTP entries of
 * {@link detectSystemProxyEnv}, `ALL_PROXY` with a `socks5h://` URL for a SOCKS proxy, and `PAC_URL` when only a
 * proxy auto-configuration file is set. A PAC file is reported, never evaluated.
 * @param platform - platform whose query produced `output`.
 * @param output - output of `scutil --proxy`, the Internet Settings registry key, or `gsettings list-recursively`.
 * @returns proxy variables; empty for a direct connection.
 * @throws on macOS when the output is not a settings dictionary or an enabled proxy has no usable address.
 */
export function systemRouteEnv(
  platform: 'darwin' | 'win32' | 'linux', output: string,
): Readonly<Record<string, string>> {
  // The strict macOS parser validates the dictionary and the HTTP addresses.
  const env: Record<string, string> = {
    ...(platform === 'darwin'
      ? parseDarwinScutilProxy(output, true)
      : platform === 'win32' ? parseWin32RegProxy(output) : parseLinuxGSettingsProxy(output)),
  }
  const { socks, pac, noProxy } = platform === 'darwin'
    ? darwinExtras(output)
    : platform === 'win32' ? win32Extras(output) : linuxExtras(output)
  if (platform === 'darwin' && socks === undefined && /^\s*SOCKSEnable\s*:\s*1\s*$/mu.test(output)) {
    throw new Error('Incomplete proxy address')
  }
  if (socks !== undefined && env['HTTPS_PROXY'] === undefined) env['ALL_PROXY'] = socks
  else if (socks === undefined && env['HTTP_PROXY'] === undefined && env['HTTPS_PROXY'] === undefined && pac !== undefined) {
    env['PAC_URL'] = pac
  }
  if (noProxy !== undefined && (env['ALL_PROXY'] !== undefined || env['PAC_URL'] !== undefined)) env['NO_PROXY'] = noProxy
  return env
}
