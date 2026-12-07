/**
 * RO-Crate 1.2 metadata projection of a ledger snapshot.
 * @module @moonweaveai/cantilune-experimental-evidence/ro-crate
 */

import type { SourceId } from './ids.ts'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { JsonLdNode, JsonLdValue, RoCrateDocument, RoCrateOptions, EvidenceRunRecord, SourceRecord } from './types.ts'
import { EVIDENCE_NAMESPACE, isoTime, type LedgerSnapshot } from './snapshot.ts'

/** Context URL of RO-Crate 1.2. */
export const RO_CRATE_CONTEXT = 'https://w3id.org/ro/crate/1.2/context'

/** Specification IRI named by the metadata descriptor's `conformsTo`. */
export const RO_CRATE_SPECIFICATION = 'https://w3id.org/ro/crate/1.2'

/** Metadata file name and descriptor `@id` fixed by RO-Crate 1.2. */
export const RO_CRATE_DESCRIPTOR_ID = 'ro-crate-metadata.json'

/** Node object that carries a string `@id`. */
type EntityNode = JsonLdNode & { readonly '@id': string }

/** Collects flattened entities and PropertyValue helpers while projecting one snapshot. */
class CrateBuilder {
  private readonly entities = new Map<string, JsonLdNode>()

  add(entity: EntityNode): JsonLdNode {
    this.entities.set(entity['@id'], entity)
    return { '@id': entity['@id'] }
  }

  /** Add one PropertyValue entity owned by `owner` and return its reference. */
  property(owner: string, name: string, value: string | number | JsonLdNode, index = 0): JsonLdNode {
    return this.add({
      '@id': `${owner}-${name}${index === 0 ? '' : `-${index}`}`,
      '@type': 'PropertyValue',
      name,
      value,
    })
  }

  sorted(): JsonLdNode[] {
    return [...this.entities].sort(([a], [b]) => a.localeCompare(b)).map(([, entity]) => entity)
  }
}

function sourceEntityId(id: SourceId): string {
  return `#${id}`
}

function sourceEntity(builder: CrateBuilder, source: SourceRecord): EntityNode {
  const id = sourceEntityId(source.id)
  const properties: JsonLdNode[] = [
    builder.property(id, 'sha256', source.contentHash),
    builder.property(id, 'retrievedAt', isoTime(source.retrievedAt)),
    ...(source.section === undefined ? [] : [builder.property(id, 'section', source.section)]),
    ...(source.figure === undefined ? [] : [builder.property(id, 'figure', source.figure)]),
  ]
  const common = {
    '@id': id,
    name: source.locator,
    additionalProperty: properties,
    ...(source.excerpt === undefined ? {} : { text: source.excerpt }),
    ...(source.page === undefined ? {} : { pagination: String(source.page) }),
  }
  switch (source.kind) {
    case 'url':
      return { ...common, '@type': 'WebPage', url: source.locator }
    case 'doi':
      return { ...common, '@type': 'ScholarlyArticle', identifier: `https://doi.org/${source.locator}`, url: `https://doi.org/${source.locator}` }
    case 'arxiv':
      return { ...common, '@type': 'ScholarlyArticle', identifier: `arXiv:${source.locator}`, url: `https://arxiv.org/abs/${source.locator}` }
    case 'dataset':
      return { ...common, '@type': 'Dataset', identifier: source.locator }
    case 'file':
    case 'session-event':
      return { ...common, '@type': 'CreativeWork', identifier: source.locator }
    case 'experiment-run':
      return {
        ...common,
        '@type': 'CreativeWork',
        identifier: source.locator,
        isBasedOn: { '@id': `#${source.locator}` },
      }
    /* v8 ignore next 3 -- SourceKind is closed and every member is handled above. */
    default:
      return assertNever(source.kind)
  }
}

function runEntity(builder: CrateBuilder, run: EvidenceRunRecord): EntityNode {
  const id = `#${run.id}`
  const fields: [string, string | number | undefined][] = [
    ['commit', run.commit],
    ['patchHash', run.patchHash],
    ['imageDigest', run.imageDigest],
    ['lockfileHash', run.lockfileHash],
    ['seed', run.seed],
    ['command', run.command],
    ['datasetHash', run.datasetHash],
    ['metricsHash', run.metricsHash],
  ]
  return {
    '@id': id,
    '@type': 'CreateAction',
    name: run.command ?? `Run ${run.id}`,
    ...(run.startedAt === undefined ? {} : { startTime: isoTime(run.startedAt) }),
    ...(run.endedAt === undefined ? {} : { endTime: isoTime(run.endedAt) }),
    additionalProperty: fields.flatMap(([name, value]) => value === undefined ? [] : [builder.property(id, name, value)]),
  }
}

/**
 * Project a snapshot into an RO-Crate 1.2 metadata document. The root dataset mentions every claim and run;
 * each claim cites its supporting sources, and every other piece of state is a PropertyValue entity.
 * @param snapshot - ledger subset to export.
 * @param options - crate name, description, and license.
 * @param datePublished - epoch milliseconds recorded as the root `datePublished`.
 * @returns the `ro-crate-metadata.json` content.
 */
export function buildRoCrate(snapshot: LedgerSnapshot, options: RoCrateOptions, datePublished: number): RoCrateDocument {
  const builder = new CrateBuilder()
  for (const source of snapshot.sources) builder.add(sourceEntity(builder, source))
  const runRefs = snapshot.runs.map(run => builder.add(runEntity(builder, run)))
  const claimRefs = snapshot.claims.map((claim) => {
    const id = `#${claim.id}`
    const agentId = `#agent-${claim.createdBy.kind}-${encodeURIComponent(claim.createdBy.id)}`
    const agent = builder.add({
      '@id': agentId,
      '@type': claim.createdBy.kind === 'human' ? 'Person' : 'Thing',
      name: `${claim.createdBy.kind}:${claim.createdBy.id}`,
    })
    const links = snapshot.links.filter(link => link.claimId === claim.id)
    const properties: JsonLdNode[] = [
      builder.property(id, 'claimKind', claim.kind),
      builder.property(id, 'status', claim.status),
      builder.property(id, 'confidence', claim.confidence),
      builder.property(id, 'session', claim.session),
      builder.property(id, 'seq', claim.seq),
      ...(claim.verifier === undefined ? [] : [builder.property(id, 'verifier', claim.verifier)]),
      ...links
        .filter(link => link.relation === 'contradicts')
        .map((link, index) => builder.property(id, 'contradictedBy', { '@id': sourceEntityId(link.sourceId) }, index)),
    ]
    const supports: JsonLdValue[] = links.filter(link => link.relation === 'supports').map(link => ({ '@id': sourceEntityId(link.sourceId) }))
    return builder.add({
      '@id': id,
      '@type': 'CreativeWork',
      additionalType: `${EVIDENCE_NAMESPACE}#Claim`,
      name: claim.text,
      dateCreated: isoTime(claim.createdAt),
      creator: agent,
      citation: supports,
      additionalProperty: properties,
    })
  })
  const license = builder.add({ '@id': options.license.id, '@type': 'CreativeWork', name: options.license.name })
  return {
    '@context': RO_CRATE_CONTEXT,
    '@graph': [
      {
        '@id': RO_CRATE_DESCRIPTOR_ID,
        '@type': 'CreativeWork',
        about: { '@id': './' },
        conformsTo: { '@id': RO_CRATE_SPECIFICATION },
      },
      {
        '@id': './',
        '@type': 'Dataset',
        name: options.name,
        description: options.description,
        datePublished: isoTime(datePublished),
        license,
        mentions: [...claimRefs, ...runRefs],
      },
      ...builder.sorted(),
    ],
  }
}
