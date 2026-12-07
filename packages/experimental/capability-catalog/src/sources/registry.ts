/**
 * The official MCP registry source, filtered by a curated allow list.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/sources/registry
 */

import z from 'zod'
import { CapabilityError } from '../errors.ts'
import { capabilityEntryId } from '../ids.ts'
import type { RegistryTransport } from '../transport.ts'
import type { CapabilityEntry, CapabilitySource, RejectedItem } from '../types.ts'

/** Settings of one registry source. */
export interface RegistrySourceOptions {
  /** Base URL of the registry, for example `https://registry.modelcontextprotocol.io`. */
  readonly url: string
  /** Server names that may enter the catalog; every other server is ignored without validation. */
  readonly allow: readonly string[]
  /** Servers requested per page. */
  readonly pageSize: number
  /** Most pages one read follows before it reports an incomplete listing. */
  readonly maxPages: number
  /** Largest accepted page body in bytes. */
  readonly maxBytes: number
  /** Performs the GET; tests pass a recorded-fixture transport. */
  readonly transport: RegistryTransport
}

/** Source name of the registry. */
export const REGISTRY_SOURCE = 'mcp-registry'

const envelope = z.object({
  servers: z.array(z.unknown()),
  metadata: z.object({ nextCursor: z.string().min(1).nullish() }).nullish(),
})

const listed = z.object({ server: z.unknown(), _meta: z.record(z.string(), z.unknown()).nullish() })
const named = z.object({ name: z.string().min(1) })

const server = z.object({
  name: z.string().min(1),
  description: z.string().default(''),
  version: z.string().min(1),
  packages: z.array(z.object({
    registryType: z.string().min(1),
    identifier: z.string().min(1),
    fileSha256: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
    transport: z.object({ type: z.string().min(1) }).optional(),
    environmentVariables: z.array(z.object({ name: z.string().min(1), isSecret: z.boolean().optional() })).default([]),
  })).default([]),
  remotes: z.array(z.object({
    type: z.string().min(1),
    url: z.string().refine(value => URL.canParse(value), 'must be a URL'),
    headers: z.array(z.object({ name: z.string().min(1), isSecret: z.boolean().optional() })).default([]),
  })).default([]),
})

const OFFICIAL_META = 'io.modelcontextprotocol.registry/official'

function pageUrl(options: RegistrySourceOptions, cursor: string | undefined): string {
  const url = new URL('/v0/servers', options.url)
  url.searchParams.set('limit', String(options.pageSize))
  url.searchParams.set('version', 'latest')
  if (cursor !== undefined) url.searchParams.set('cursor', cursor)
  return url.href
}

function statusOf(meta: Record<string, unknown> | null | undefined): unknown {
  const official = meta?.[OFFICIAL_META]
  return typeof official === 'object' && official !== null && 'status' in official ? official.status : undefined
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort()
}

/** Pin over every package: each package's `sha256:<hex>`, sorted and joined by commas; none when any package declares no digest. */
function pinOf(digests: readonly (string | undefined)[]): string | undefined {
  const declared = digests.flatMap(digest => digest === undefined ? [] : [`sha256:${digest}`])
  return declared.length === 0 || declared.length < digests.length ? undefined : declared.sort().join(',')
}

function toEntry(parsed: z.output<typeof server>): CapabilityEntry {
  const separator = parsed.name.indexOf('/')
  const secrets = [
    ...parsed.packages.flatMap(pack => pack.environmentVariables),
    ...parsed.remotes.flatMap(remote => remote.headers),
  ].filter(input => input.isSecret === true).map(input => input.name)
  const digests = parsed.packages.map(pack => pack.fileSha256)
  const transports = parsed.packages.map(pack => `transport:${pack.transport?.type ?? 'stdio'}`)
    .concat(parsed.remotes.map(remote => `transport:${remote.type}`))
  return {
    id: capabilityEntryId('mcp-server', parsed.name, parsed.version),
    kind: 'mcp-server',
    name: parsed.name,
    description: parsed.description,
    publisher: separator > 0 ? parsed.name.slice(0, separator) : parsed.name,
    publisherEvidence: 'registry',
    version: parsed.version,
    digest: pinOf(digests),
    permissions: sorted(['runs-in-environment', ...transports, ...secrets.length > 0 ? ['secrets'] : []]),
    network: sorted(parsed.remotes.map(remote => new URL(remote.url).hostname)),
    credentials: sorted(secrets),
    costNotes: parsed.remotes.length > 0 ? 'Remote server: its operator sets usage costs.' : '',
  }
}

/**
 * Build the MCP registry source. A read lists servers page by page, keeps those whose name is on the allow list, and
 * stops once every allowed name was seen. An allowed name the finished listing never showed is rejected as one item.
 * Secret environment variables of packages and secret headers of remotes become credentials.
 * @param options - registry location, allow list, limits, and transport.
 * @returns the source; its reads reject with `CAPABILITY_SOURCE_UNREACHABLE` for a network failure or non-2xx status,
 *   `CAPABILITY_SOURCE_INVALID` for a page that is not the registry's list format, and `CAPABILITY_SOURCE_INCOMPLETE`
 *   when `maxPages` ends the listing before every allowed name was seen and a next page exists.
 */
export function registrySource(options: RegistrySourceOptions): CapabilitySource {
  const allowed = new Set(options.allow)
  return {
    name: REGISTRY_SOURCE,
    async read(signal) {
      const entries: CapabilityEntry[] = []
      const rejected: RejectedItem[] = []
      const seen = new Set<string>()
      let cursor: string | undefined
      for (let page = 0; page < options.maxPages; page += 1) {
        const body = await fetchPage(options, pageUrl(options, cursor), signal)
        for (const [position, item] of body.servers.entries()) {
          const wrapped = listed.safeParse(item)
          const name = wrapped.success ? named.safeParse(wrapped.data.server) : undefined
          if (!wrapped.success || name?.success !== true) {
            rejected.push({ item: `page ${page + 1} item ${position + 1}`, reason: 'item has no server name' })
            continue
          }
          if (!allowed.has(name.data.name)) continue
          seen.add(name.data.name)
          const status = statusOf(wrapped.data._meta)
          if (status !== undefined && status !== 'active') {
            rejected.push({ item: name.data.name, reason: 'registry status is not active' })
            continue
          }
          const parsed = server.safeParse(wrapped.data.server)
          if (parsed.success) entries.push(toEntry(parsed.data))
          else rejected.push({ item: name.data.name, reason: describeIssue(parsed.error) })
        }
        cursor = body.metadata?.nextCursor ?? undefined
        if (seen.size === allowed.size) return { entries, rejected }
        if (cursor === undefined) return { entries, rejected: [...rejected, ...missing(allowed, seen)] }
      }
      throw new CapabilityError(`The MCP registry listing exceeds ${options.maxPages} pages.`, 'CAPABILITY_SOURCE_INCOMPLETE')
    },
  }
}

/** One rejection per allowed server name the finished listing never showed, so a misspelled or renamed entry is reported. */
function missing(allowed: ReadonlySet<string>, seen: ReadonlySet<string>): RejectedItem[] {
  return [...allowed].filter(name => !seen.has(name)).sort().map(name => ({ item: name, reason: 'allowed server is not listed by the registry' }))
}

function describeIssue(error: z.ZodError): string {
  const first = error.issues.slice(0, 1).map(issue => `${issue.path.map(String).join('.')}: ${issue.message}`)
  return `invalid server record: ${first.join('')}`
}

async function fetchPage(options: RegistrySourceOptions, url: string, signal: AbortSignal): Promise<z.output<typeof envelope>> {
  let response
  try {
    response = await options.transport({ url, signal, maxBytes: options.maxBytes })
  } catch (error: unknown) {
    if (signal.aborted) throw signal.reason
    if (error instanceof CapabilityError) throw error
    throw new CapabilityError('The MCP registry could not be reached.', 'CAPABILITY_SOURCE_UNREACHABLE')
  }
  if (response.status < 200 || response.status > 299) {
    throw new CapabilityError(`The MCP registry answered with status ${response.status}.`, 'CAPABILITY_SOURCE_UNREACHABLE')
  }
  let json: unknown
  try {
    json = JSON.parse(response.body)
  } catch {
    // The parser's message can quote registry content; the report states only that the body is not JSON.
    throw new CapabilityError('The MCP registry response is not JSON.', 'CAPABILITY_SOURCE_INVALID')
  }
  const parsed = envelope.safeParse(json)
  if (!parsed.success) throw new CapabilityError('The MCP registry response is not a server list.', 'CAPABILITY_SOURCE_INVALID')
  return parsed.data
}
