/** Public feed routes resolved from a resource chosen within Orsus. */
import { queryInputs } from './routes/query-sources.ts'
import { researchInputs } from './routes/research-inputs.ts'
import { federatedFamilyInputs } from './routes/federated-families.ts'
import { repositoryChannelInputs } from './routes/repository-channel.ts'
import { siteInputs } from './routes/sites.ts'
import { federatedAppInputs } from './routes/federated-apps.ts'
import { publisherAppInputs } from './routes/publisher-apps.ts'
import { activityPubInput } from './routes/activitypub.ts'
import { socialInputs } from './routes/social-inputs.ts'
import { inputSources as csdnInputs } from './platform-batches/batch-08.ts'
import { inputSources as gameInputs } from './platform-batches/batch-13.ts'
import { wave1Inputs } from './platform-batches/wave1/registry.ts'
import { wave2Inputs } from './platform-batches/wave2/registry.ts'
import { wave3Inputs } from './platform-batches/wave3/registry.ts'
import { isLegacyFeedFlowExcluded } from './legacy-flow-exclusions.ts'
import { wave4Inputs } from './platform-batches/wave4/registry.ts'
import { wave5Inputs } from './platform-batches/wave5/registry.ts'
import { wave6Inputs } from './platform-batches/wave6/registry.ts'
import { wave7Inputs } from './platform-batches/wave7/registry.ts'
import type { FeedFlow, FeedInputKind, ParsedFeedItem } from './types.ts'

/** The resource selector, supported flows, and endpoint resolver for a public adapter. */
export interface FeedInputAdapter {
  input: FeedInputKind
  flows: readonly FeedFlow[]
  /** Flows whose input is a provider-native text search query. */
  nativeSearch?: readonly FeedFlow[]
  format: 'xml' | 'json'
  /** Input kind used by one flow when it differs from {@link FeedInputAdapter.input}. */
  inputByFlow?: Partial<Record<FeedFlow, FeedInputKind>>
  /** Hard-coded provider origin when input can select a resource but cannot select the network host. */
  fixedOrigin?: string
  resolve(input: string, flow: FeedFlow): URL | undefined
  parse?: (body: string) => readonly ParsedFeedItem[]
  /** Read a fixed-origin provider using its bounded fetch transport. */
  readFixed?: (url: URL, fetcher: typeof fetch) => Promise<readonly ParsedFeedItem[]>
  /** Permit one alternate-family GET after a direct TLS connection reset within the request budget. */
  alternateAddressOnReset?: true
  /** Protocol-specific media negotiation for document chains. */
  negotiation?: 'activitypub'
  /** Media ranges for anonymous pinned resource reads. Omit to use the transport default. */
  accept?: string
  /** Accept a document that a publisher labels as HTML when it declares itself as an XML feed. */
  declaredXmlFeed?: true
  /** Maximum number of protocol documents required for one bounded read. */
  maxRequests?: number
  /** Minimum interval between requests to this provider under its published API policy. */
  requestIntervalMs?: number
  /** Scope the provider interval to each resolved resource URL when its policy is per feed. */
  requestIntervalScope?: 'resource'
  /** Read a bounded protocol document chain through the pinned Host transport. */
  read?: (url: URL, get: (url: URL) => Promise<string>) => Promise<readonly ParsedFeedItem[]>
}

function syndication(format: 'xml' | 'json', flows: readonly FeedFlow[]): FeedInputAdapter {
  return {
    input: 'url', flows, format, resolve: input => new URL(input),
    ...(format === 'xml' && {
      accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml', declaredXmlFeed: true,
    }),
  }
}

const legacyInputEntries: readonly (readonly [string, FeedInputAdapter])[] = [
  ['RSS / Atom 任意网站', syndication('xml', ['F2', 'F4', 'F5'])],
  ['JSON Feed任意网站', syndication('json', ['F2', 'F4', 'F5'])],
  ['Podcast通用RSS', syndication('xml', ['F2', 'F5'])],
  ['ActivityPub实例', activityPubInput],
  ...repositoryChannelInputs, ...siteInputs, ...socialInputs, ...federatedAppInputs, ...publisherAppInputs,
  ...queryInputs, ...researchInputs, ...federatedFamilyInputs,
  ...csdnInputs, ...gameInputs, ...wave1Inputs, ...wave2Inputs, ...wave3Inputs,
]

/** Combine selector metadata without discarding another flow's reader.
 * @param entries - Adapters in precedence order, with the last matching flow winning.
 * @returns Catalog metadata and the flow-specific reader lookup.
 */
export function createFeedInputRegistry(entries: readonly (readonly [string, FeedInputAdapter])[]): {
  sources: ReadonlyMap<string, FeedInputAdapter>
  get(sourceName: string, flow: FeedFlow): FeedInputAdapter | undefined
} {
  const readers = new Map<string, Map<FeedFlow, FeedInputAdapter>>()
  for (const [name, adapter] of entries) {
    let flows = readers.get(name)
    if (!flows) { flows = new Map(); readers.set(name, flows) }
    for (const flow of adapter.flows) flows.set(flow, adapter)
  }
  const sources = new Map<string, FeedInputAdapter>()
  for (const [name, readersByFlow] of readers) {
    const first = readersByFlow.values().next().value
    if (!first) continue
    const flows = [...readersByFlow.keys()]
    const inputByFlow: Partial<Record<FeedFlow, FeedInputKind>> = {}
    const nativeSearch: FeedFlow[] = []
    for (const [flow, adapter] of readersByFlow) {
      inputByFlow[flow] = adapter.inputByFlow?.[flow] ?? adapter.input
      if (adapter.nativeSearch?.includes(flow)) nativeSearch.push(flow)
    }
    sources.set(name, {
      ...first, flows, inputByFlow, nativeSearch,
      resolve: (input, flow) => readersByFlow.get(flow)?.resolve(input, flow),
    })
  }
  return { sources, get: (name, flow) => readers.get(name)?.get(flow) }
}

const inputRegistry = createFeedInputRegistry([
  ...legacyInputEntries.map(([name, adapter]): readonly [string, FeedInputAdapter] => [name, {
    ...adapter, flows: adapter.flows.filter(flow => !isLegacyFeedFlowExcluded('host-resource', name, flow)),
  }]),
  ...wave4Inputs,
  ...wave5Inputs, ...wave6Inputs, ...wave7Inputs,
])

/** Catalog selector metadata; use getInputAdapter to execute a particular flow. */
export const inputSources = inputRegistry.sources

/** Resolve the reader owning one source and flow.
 * @param sourceName - Exact catalog source name.
 * @param flow - Requested flow.
 * @returns The matching reader, including its parser and transport settings.
 */
export function getInputAdapter(sourceName: string, flow: FeedFlow): FeedInputAdapter | undefined {
  return inputRegistry.get(sourceName, flow)
}
