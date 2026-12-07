/**
 * Read operating-system HTTP/HTTPS proxy settings as a fallback when no proxy environment variable is set.
 * @module @moonweaveai/cantilune-http-proxy/system-proxy
 */

import { execFileSync } from 'node:child_process'

/** Subprocess runner used to query OS proxy configuration; replaceable in unit tests. */
export type SystemProxyExec = (file: string, args: readonly string[]) => string

function defaultExec(file: string, args: readonly string[]): string {
  return execFileSync(file, args, {
    encoding: 'utf8',
    timeout: 1500,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

function formatProxyUrl(host: string, port?: string): string | undefined {
  const trimmedHost = host.trim()
  if (trimmedHost === '') return undefined
  if (/^https?:\/\//i.test(trimmedHost)) return trimmedHost
  const trimmedPort = port?.trim() ?? ''
  if (trimmedPort !== '' && /^\d+$/.test(trimmedPort)) {
    const bracketed = trimmedHost.includes(':') && !trimmedHost.startsWith('[') ? `[${trimmedHost}]` : trimmedHost
    return `http://${bracketed}:${trimmedPort}`
  }
  return `http://${trimmedHost}`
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

function parseDarwinScutilProxy(output: string): Readonly<Record<string, string>> {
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
      return parseDarwinScutilProxy(exec('/usr/sbin/scutil', ['--proxy']))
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
