/**
 * RO-Crate 1.2 release bundle builder and validator.
 * Reuses `ctx.evidence.exportRoCrate` for claims, sources, and reproducibility-tuple runs,
 * and enriches the `@graph` with campaign lineage, explicit `frame.asOf` cutoff disclosure,
 * and SHA-256 digests of every assembled release artifact.
 * @module @moonweaveai/cantilune-experimental-research-loop/release/ro-crate
 */

import {
  RO_CRATE_CONTEXT,
  RO_CRATE_DESCRIPTOR_ID,
  RO_CRATE_SPECIFICATION,
  type ClaimId,
  type EvidenceService,
  type JsonLdNode,
  type JsonLdValue,
  type RoCrateDocument,
} from '@moonweaveai/cantilune-experimental-evidence'
import { ResearchLoopError } from '../errors.ts'
import type { CampaignSnapshot } from '../types.ts'
import { sha256Hex, type ArxivPackageResult } from './arxiv.ts'
import type { ReproPackageResult } from './repro.ts'

/** Default SPDX/CC license applied to release RO-Crates when none is explicitly provided. */
export const DEFAULT_RO_CRATE_LICENSE = {
  id: 'https://creativecommons.org/licenses/by/4.0/',
  name: 'CC-BY-4.0',
} as const

/** License metadata attached to a release RO-Crate 1.2 bundle. */
export interface ReleaseRoCrateLicense {
  /** Absolute license IRI (for example an SPDX or Creative Commons URL). */
  readonly id: string
  /** Human-readable license name. */
  readonly name: string
}

/** Input to {@link buildReleaseRoCrate}. */
export interface BuildReleaseRoCrateInput {
  /** Campaign snapshot being packaged. */
  readonly snapshot: CampaignSnapshot
  /** Non-retracted verified claim ids included in the release bundle. */
  readonly includedClaimIds: readonly ClaimId[]
  /** Retracted claim ids explicitly excluded from the release bundle. */
  readonly excludedRetractedClaimIds: readonly ClaimId[]
  /** Release bundle title. */
  readonly title: string
  /** Explicit point-in-time cutoff disclosure when `frame.asOf` is set. */
  readonly cutoffDisclosure?: string | undefined
  /** Optional target venue or archive label. */
  readonly target?: string | undefined
  /** Optional assembled arXiv package whose SHA-256 digests are recorded in the crate. */
  readonly arxiv?: ArxivPackageResult | undefined
  /** Optional clean reproduction repository whose SHA-256 digests are recorded in the crate. */
  readonly repro?: ReproPackageResult | undefined
  /** Optional mounted `ctx.evidence` ledger supplying verified claims, sources, and runs. */
  readonly evidence?: EvidenceService | undefined
  /** Optional license metadata; defaults to CC-BY-4.0. */
  readonly license?: ReleaseRoCrateLicense | undefined
  /** Publication timestamp in epoch milliseconds. */
  readonly datePublished: number
}

/** Result returned by {@link buildReleaseRoCrate}. */
export interface ReleaseRoCrateResult {
  /** Standard RO-Crate 1.2 descriptor filename (`ro-crate-metadata.json`). */
  readonly descriptorPath: typeof RO_CRATE_DESCRIPTOR_ID
  /** Validated RO-Crate 1.2 JSON-LD metadata document. */
  readonly document: RoCrateDocument
  /** Pretty-printed UTF-8 JSON representation of `ro-crate-metadata.json`. */
  readonly json: string
  /** SHA-256 hex digest of `json`. */
  readonly sha256: string
}

/** Validation outcome returned by {@link validateRoCrateDocument}. */
export interface RoCrateValidationResult {
  /** `true` when every RO-Crate 1.2 structural and reference invariant passed. */
  readonly valid: boolean
  /** Human-readable violation messages; empty when `valid === true`. */
  readonly errors: readonly string[]
}

function isJsonLdArray(value: JsonLdValue | undefined): value is readonly JsonLdValue[] {
  return Array.isArray(value)
}

function asNode(value: JsonLdValue | undefined): JsonLdNode | undefined {
  if (typeof value !== 'object' || value === null || isJsonLdArray(value)) return undefined
  return value
}

function asArray(value: JsonLdValue | undefined): readonly JsonLdValue[] {
  if (value === undefined) return []
  return isJsonLdArray(value) ? value : [value]
}

function propertyNode(ownerId: string, name: string, value: string | number | JsonLdNode): JsonLdNode {
  return {
    '@id': `${ownerId}-${name}`,
    '@type': 'PropertyValue',
    name,
    value,
  }
}

function collectInternalRefs(value: JsonLdValue, refs: Set<string>): void {
  if (isJsonLdArray(value)) {
    for (const item of value) collectInternalRefs(item, refs)
    return
  }
  const node = asNode(value)
  if (node === undefined) return
  const keys = Object.keys(node)
  if (keys.length === 1 && keys[0] === '@id' && typeof node['@id'] === 'string') {
    const id = node['@id']
    if (id.startsWith('#') || id === './' || id === RO_CRATE_DESCRIPTOR_ID) {
      refs.add(id)
    }
    return
  }
  for (const [key, field] of Object.entries(node)) {
    if (key === '@id') continue
    collectInternalRefs(field, refs)
  }
}

/**
 * Validate structural conformance of an RO-Crate 1.2 metadata document (`ro-crate-metadata.json`),
 * verifying `@context`, metadata descriptor (`conformsTo`), root `./` `Dataset`, unique `@id`s,
 * zero dangling internal `@id` references, and optional expected `frame.asOf` disclosure.
 * @param document - candidate RO-Crate 1.2 document.
 * @param options - optional expected `asOf` cutoff date that must be disclosed in the crate.
 * @returns validation result with any structural error messages.
 */
export function validateRoCrateDocument(
  document: RoCrateDocument,
  options: { readonly expectedAsOf?: string | undefined } = {},
): RoCrateValidationResult {
  const errors: string[] = []
  if (document['@context'] !== RO_CRATE_CONTEXT) {
    errors.push(`@context must equal "${RO_CRATE_CONTEXT}"`)
  }
  const graph: readonly JsonLdNode[] = document['@graph']
  if (graph.length < 2) {
    errors.push('@graph must contain at least the descriptor and root dataset nodes')
    return { valid: false, errors }
  }

  const byId = new Map<string, JsonLdNode>()
  for (const node of graph) {
    const id = node['@id']
    if (typeof id !== 'string' || id.trim().length === 0) {
      errors.push('every @graph entity must carry a non-empty string @id')
      continue
    }
    if (byId.has(id)) {
      errors.push(`duplicate @id "${id}" in @graph`)
      continue
    }
    byId.set(id, node)
  }

  const descriptor = byId.get(RO_CRATE_DESCRIPTOR_ID)
  if (descriptor === undefined) {
    errors.push(`missing metadata descriptor "${RO_CRATE_DESCRIPTOR_ID}"`)
  } else {
    const about = asNode(descriptor.about)
    const conformsTo = asNode(descriptor.conformsTo)
    if (about?.['@id'] !== './') {
      errors.push(`descriptor "${RO_CRATE_DESCRIPTOR_ID}" must reference about: { "@id": "./" }`)
    }
    if (conformsTo?.['@id'] !== RO_CRATE_SPECIFICATION) {
      errors.push(`descriptor "${RO_CRATE_DESCRIPTOR_ID}" must conform to "${RO_CRATE_SPECIFICATION}"`)
    }
  }

  const root = byId.get('./')
  if (root === undefined) {
    errors.push('missing root dataset entity "./"')
  } else {
    const types = asArray(root['@type'])
    if (!types.includes('Dataset')) {
      errors.push('root entity "./" must declare @type "Dataset"')
    }
    if (typeof root.name !== 'string' || root.name.trim().length === 0) {
      errors.push('root dataset "./" requires a non-empty name')
    }
    if (typeof root.description !== 'string' || root.description.trim().length === 0) {
      errors.push('root dataset "./" requires a non-empty description')
    }
    if (typeof root.datePublished !== 'string' || root.datePublished.trim().length === 0) {
      errors.push('root dataset "./" requires datePublished')
    }
    if (asNode(root.license)?.['@id'] === undefined) {
      errors.push('root dataset "./" requires a license reference')
    }
  }

  // Verify every internal reference resolves to a node in `@graph`.
  const internalRefs = new Set<string>()
  for (const node of graph) {
    collectInternalRefs(node, internalRefs)
  }
  for (const ref of internalRefs) {
    if (!byId.has(ref)) {
      errors.push(`dangling internal reference "${ref}" in @graph`)
    }
  }

  const expectedAsOf = options.expectedAsOf
  if (expectedAsOf !== undefined) {
    const props = [...byId.values()].filter(node => node['@type'] === 'PropertyValue')
    const hasAsOf = props.some(prop => prop.name === 'frame.asOf' && prop.value === expectedAsOf)
    const hasDisclosure = props.some(
      prop => prop.name === 'cutoffDisclosure'
        && typeof prop.value === 'string'
        && prop.value.includes(expectedAsOf),
    )
    if (!hasAsOf || !hasDisclosure) {
      errors.push(`RO-Crate must disclose frame.asOf=${expectedAsOf} and its cutoffDisclosure`)
    }
  }

  return { valid: errors.length === 0, errors }
}

/**
 * Produce a validated RO-Crate 1.2 descriptor (`ro-crate-metadata.json`) by combining
 * `ctx.evidence.exportRoCrate(...)` with campaign state-graph lineage, `frame.asOf` cutoff disclosure,
 * and SHA-256 digests for any assembled arXiv and clean reproduction packages.
 * @param input - campaign snapshot, non-retracted claims, optional artifacts, evidence ledger, and license.
 * @returns validated RO-Crate 1.2 document, serialized JSON, and SHA-256 digest.
 * @throws ResearchLoopError `RESEARCH_LOOP_RO_CRATE_INVALID` if validation fails.
 */
export function buildReleaseRoCrate(input: BuildReleaseRoCrateInput): ReleaseRoCrateResult {
  const { snapshot } = input
  const license = input.license ?? DEFAULT_RO_CRATE_LICENSE
  if (!URL.canParse(license.id) || license.name.trim().length === 0) {
    throw new ResearchLoopError('RO-Crate license requires a valid absolute IRI and non-empty name', 'RESEARCH_LOOP_INPUT_INVALID')
  }

  const description = [
    snapshot.campaign.question,
    ...(input.cutoffDisclosure === undefined ? [] : [input.cutoffDisclosure]),
  ].join(' ')

  const evidence = input.evidence
  let baseDoc: RoCrateDocument
  if (evidence !== undefined) {
    baseDoc = evidence.exportRoCrate({
      claimIds: input.includedClaimIds.filter(id => evidence.getClaim(id) !== undefined),
      name: input.title,
      description,
      license,
    })
  } else {
    baseDoc = {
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
          name: input.title,
          description,
          datePublished: new Date(input.datePublished).toISOString(),
          license: { '@id': license.id },
          mentions: [],
        },
        {
          '@id': license.id,
          '@type': 'CreativeWork',
          name: license.name,
        },
      ],
    }
  }

  const activeFrame = snapshot.nodes.find(node => node.id === snapshot.campaign.activeFrameNodeId)
  const asOf = activeFrame?.asOf ?? snapshot.campaign.asOf

  const addedEntities = new Map<string, JsonLdNode>()
  const addEntity = (entity: JsonLdNode & { readonly '@id': string }): JsonLdNode => {
    addedEntities.set(entity['@id'], entity)
    return { '@id': entity['@id'] }
  }
  const addProp = (owner: string, name: string, value: string | number | JsonLdNode): JsonLdNode => {
    const node = propertyNode(owner, name, value)
    return addEntity(node as JsonLdNode & { readonly '@id': string })
  }

  // Campaign lineage entity.
  const campaignEntityId = `#campaign-${snapshot.campaign.id}`
  const campaignProps: JsonLdNode[] = [
    addProp(campaignEntityId, 'campaignId', snapshot.campaign.id),
    addProp(campaignEntityId, 'campaignStatus', snapshot.campaign.status),
    addProp(campaignEntityId, 'activeFrameNodeId', snapshot.campaign.activeFrameNodeId),
    addProp(campaignEntityId, 'nodeCount', snapshot.nodes.length),
    addProp(campaignEntityId, 'edgeCount', snapshot.edges.length),
    addProp(campaignEntityId, 'includedClaimCount', input.includedClaimIds.length),
    addProp(campaignEntityId, 'excludedRetractedClaimCount', input.excludedRetractedClaimIds.length),
  ]
  if (input.target !== undefined) {
    campaignProps.push(addProp(campaignEntityId, 'releaseTarget', input.target))
  }
  if (asOf !== undefined) {
    campaignProps.push(addProp(campaignEntityId, 'frame.asOf', asOf))
  }
  if (input.cutoffDisclosure !== undefined) {
    campaignProps.push(addProp(campaignEntityId, 'cutoffDisclosure', input.cutoffDisclosure))
  }
  const campaignRef = addEntity({
    '@id': campaignEntityId,
    '@type': 'CreativeWork',
    name: snapshot.campaign.title,
    description: snapshot.campaign.question,
    additionalProperty: campaignProps,
  })

  const hasPartRefs: JsonLdNode[] = []
  const rootProps: JsonLdNode[] = []

  if (asOf !== undefined) {
    rootProps.push(addProp('#release-root', 'frame.asOf', asOf))
  }
  if (input.cutoffDisclosure !== undefined) {
    rootProps.push(addProp('#release-root', 'cutoffDisclosure', input.cutoffDisclosure))
  }

  // arXiv package entity + SHA-256 digests.
  if (input.arxiv !== undefined) {
    const arxivId = '#release-arxiv'
    const arxivPartRefs: JsonLdNode[] = input.arxiv.digests.map((digest, index) => {
      const partId = `#release-arxiv-file-${index}`
      const shaProp = addProp(partId, 'sha256', digest.sha256)
      const sizeProp = addProp(partId, 'contentSize', digest.bytes)
      return addEntity({
        '@id': partId,
        '@type': 'File',
        name: digest.path,
        additionalProperty: [shaProp, sizeProp],
      })
    })
    const arxivRef = addEntity({
      '@id': arxivId,
      '@type': 'Dataset',
      name: `arXiv source package (${input.arxiv.entrypoint})`,
      hasPart: arxivPartRefs,
      additionalProperty: [
        addProp(arxivId, 'sha256', input.arxiv.packageSha256),
        addProp(arxivId, 'entrypoint', input.arxiv.entrypoint),
        addProp(arxivId, 'texImage', input.arxiv.compile.texImage),
        addProp(arxivId, 'fileCount', input.arxiv.files.length),
      ],
    })
    hasPartRefs.push(arxivRef)
    rootProps.push(addProp('#release-root', 'arxivPackageSha256', input.arxiv.packageSha256))
  }

  // Clean reproduction repository entity + SHA-256 digests.
  if (input.repro !== undefined) {
    const reproId = '#release-repro'
    const reproPartRefs: JsonLdNode[] = input.repro.manifest.includedFiles.map((digest, index) => {
      const partId = `#release-repro-file-${index}`
      const shaProp = addProp(partId, 'sha256', digest.sha256)
      const sizeProp = addProp(partId, 'contentSize', digest.bytes)
      return addEntity({
        '@id': partId,
        '@type': 'File',
        name: digest.path,
        additionalProperty: [shaProp, sizeProp],
      })
    })
    const reproProps: JsonLdNode[] = [
      addProp(reproId, 'sha256', input.repro.manifest.treeSha256),
      addProp(reproId, 'lockfileOrContainer', input.repro.manifest.lockfileOrContainer),
      addProp(reproId, 'licensePath', input.repro.manifest.licensePath),
      addProp(reproId, 'fileCount', input.repro.files.length),
    ]
    if (input.repro.manifest.modelCardPath !== undefined) {
      reproProps.push(addProp(reproId, 'modelCardPath', input.repro.manifest.modelCardPath))
    }
    if (input.repro.manifest.datasetCardPath !== undefined) {
      reproProps.push(addProp(reproId, 'datasetCardPath', input.repro.manifest.datasetCardPath))
    }
    const reproRef = addEntity({
      '@id': reproId,
      '@type': 'Dataset',
      name: 'Clean reproduction repository',
      hasPart: reproPartRefs,
      additionalProperty: reproProps,
    })
    hasPartRefs.push(reproRef)
    rootProps.push(addProp('#release-root', 'reproTreeSha256', input.repro.manifest.treeSha256))
  }

  // Merge enriched properties and references onto the root `./` dataset while preserving all evidence entities.
  const mergedGraph: JsonLdNode[] = []
  const existingIds = new Set<string>()
  for (const node of baseDoc['@graph']) {
    const id = node['@id']
    if (typeof id === 'string') existingIds.add(id)
    if (id === './') {
      const existingMentions = asArray(node.mentions)
      const existingHasPart = asArray(node.hasPart)
      const existingProps = asArray(node.additionalProperty)
      const updatedRoot: JsonLdNode = {
        ...node,
        mentions: [...existingMentions, campaignRef],
        ...(hasPartRefs.length > 0 ? { hasPart: [...existingHasPart, ...hasPartRefs] } : {}),
        ...(rootProps.length > 0 ? { additionalProperty: [...existingProps, ...rootProps] } : {}),
      }
      mergedGraph.push(updatedRoot)
    } else {
      mergedGraph.push(node)
    }
  }

  const sortedAdded = [...addedEntities.entries()]
    .filter(([id]) => !existingIds.has(id))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, entity]) => entity)

  const document: RoCrateDocument = {
    '@context': RO_CRATE_CONTEXT,
    '@graph': [...mergedGraph, ...sortedAdded],
  }

  const validation = validateRoCrateDocument(document, { expectedAsOf: asOf })
  if (!validation.valid) {
    throw new ResearchLoopError(
      `generated RO-Crate 1.2 document failed validation: ${validation.errors.join('; ')}`,
      'RESEARCH_LOOP_RO_CRATE_INVALID',
      { campaignId: snapshot.campaign.id },
    )
  }

  const json = `${JSON.stringify(document, null, 2)}\n`
  return {
    descriptorPath: RO_CRATE_DESCRIPTOR_ID,
    document,
    json,
    sha256: sha256Hex(json),
  }
}
