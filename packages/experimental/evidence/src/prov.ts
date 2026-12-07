/**
 * PROV-O JSON-LD projection of a ledger snapshot.
 * @module @moonweaveai/cantilune-experimental-evidence/prov
 */

import type { JsonLdNode, ProvJsonLdDocument, EvidenceRunRecord, SourceRecord } from './types.ts'
import { agentIri, EVIDENCE_NAMESPACE, isoTime, nodeIri, type LedgerSnapshot } from './snapshot.ts'

const PROV_CONTEXT: JsonLdNode = {
  prov: 'http://www.w3.org/ns/prov#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  ev: `${EVIDENCE_NAMESPACE}#`,
  Entity: 'prov:Entity',
  Activity: 'prov:Activity',
  Agent: 'prov:Agent',
  wasDerivedFrom: { '@id': 'prov:wasDerivedFrom', '@type': '@id' },
  wasGeneratedBy: { '@id': 'prov:wasGeneratedBy', '@type': '@id' },
  wasAttributedTo: { '@id': 'prov:wasAttributedTo', '@type': '@id' },
  generatedAtTime: { '@id': 'prov:generatedAtTime', '@type': 'xsd:dateTime' },
  startedAtTime: { '@id': 'prov:startedAtTime', '@type': 'xsd:dateTime' },
  endedAtTime: { '@id': 'prov:endedAtTime', '@type': 'xsd:dateTime' },
  contradictedBy: { '@id': 'ev:contradictedBy', '@type': '@id' },
  Claim: 'ev:Claim',
  Source: 'ev:Source',
  text: 'ev:text',
  claimKind: 'ev:claimKind',
  status: 'ev:status',
  verifier: 'ev:verifier',
  confidence: { '@id': 'ev:confidence', '@type': 'xsd:double' },
  session: 'ev:session',
  seq: { '@id': 'ev:seq', '@type': 'xsd:integer' },
  sourceKind: 'ev:sourceKind',
  locator: 'ev:locator',
  contentHash: 'ev:contentHash',
  excerpt: 'ev:excerpt',
  page: { '@id': 'ev:page', '@type': 'xsd:integer' },
  section: 'ev:section',
  figure: 'ev:figure',
  commit: 'ev:commit',
  patchHash: 'ev:patchHash',
  imageDigest: 'ev:imageDigest',
  lockfileHash: 'ev:lockfileHash',
  seed: 'ev:seed',
  command: 'ev:command',
  datasetHash: 'ev:datasetHash',
  metricsHash: 'ev:metricsHash',
}

function sourceNode(source: SourceRecord): JsonLdNode {
  return {
    '@id': nodeIri('source', source.id),
    '@type': ['Entity', 'Source'],
    sourceKind: source.kind,
    locator: source.locator,
    contentHash: source.contentHash,
    generatedAtTime: isoTime(source.retrievedAt),
    ...(source.excerpt === undefined ? {} : { excerpt: source.excerpt }),
    ...(source.page === undefined ? {} : { page: source.page }),
    ...(source.section === undefined ? {} : { section: source.section }),
    ...(source.figure === undefined ? {} : { figure: source.figure }),
    ...(source.kind === 'experiment-run' ? { wasGeneratedBy: nodeIri('run', source.locator) } : {}),
  }
}

function runNode(run: EvidenceRunRecord): JsonLdNode {
  return {
    '@id': nodeIri('run', run.id),
    '@type': 'Activity',
    ...(run.startedAt === undefined ? {} : { startedAtTime: isoTime(run.startedAt) }),
    ...(run.endedAt === undefined ? {} : { endedAtTime: isoTime(run.endedAt) }),
    ...(run.commit === undefined ? {} : { commit: run.commit }),
    ...(run.patchHash === undefined ? {} : { patchHash: run.patchHash }),
    ...(run.imageDigest === undefined ? {} : { imageDigest: run.imageDigest }),
    ...(run.lockfileHash === undefined ? {} : { lockfileHash: run.lockfileHash }),
    ...(run.seed === undefined ? {} : { seed: run.seed }),
    ...(run.command === undefined ? {} : { command: run.command }),
    ...(run.datasetHash === undefined ? {} : { datasetHash: run.datasetHash }),
    ...(run.metricsHash === undefined ? {} : { metricsHash: run.metricsHash }),
  }
}

/**
 * Project a snapshot into PROV-O JSON-LD. Claims and sources are entities, runs are activities,
 * creators are agents. A supporting link is `wasDerivedFrom` and a contradicting link is `ev:contradictedBy`.
 * @param snapshot - ledger subset to export.
 * @returns a JSON-LD document with an inline context and no remote references.
 */
export function buildProvJsonLd(snapshot: LedgerSnapshot): ProvJsonLdDocument {
  const agents = new Map<string, JsonLdNode>()
  const claimNodes = snapshot.claims.map((claim) => {
    const agent = agentIri(claim.createdBy)
    agents.set(agent, { '@id': agent, '@type': 'Agent' })
    const linked = (relation: 'supports' | 'contradicts'): string[] => snapshot.links
      .filter(link => link.claimId === claim.id && link.relation === relation)
      .map(link => nodeIri('source', link.sourceId))
    const supports = linked('supports')
    const contradicts = linked('contradicts')
    return {
      '@id': nodeIri('claim', claim.id),
      '@type': ['Entity', 'Claim'],
      text: claim.text,
      claimKind: claim.kind,
      status: claim.status,
      confidence: claim.confidence,
      session: claim.session,
      seq: claim.seq,
      generatedAtTime: isoTime(claim.createdAt),
      wasAttributedTo: agent,
      ...(claim.verifier === undefined ? {} : { verifier: claim.verifier }),
      ...(supports.length === 0 ? {} : { wasDerivedFrom: supports }),
      ...(contradicts.length === 0 ? {} : { contradictedBy: contradicts }),
    } satisfies JsonLdNode
  })
  return {
    '@context': PROV_CONTEXT,
    '@graph': [
      ...[...agents].sort(([a], [b]) => a.localeCompare(b)).map(([, agent]) => agent),
      ...claimNodes,
      ...snapshot.sources.map(sourceNode),
      ...snapshot.runs.map(runNode),
    ],
  }
}
