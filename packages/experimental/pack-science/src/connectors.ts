/**
 * Read-only scientific API connectors: NCBI Entrez, UniProt, RCSB PDB, AlphaFold DB, ChEMBL, Reactome,
 * ClinicalTrials.gov, and Galaxy. Every response emits a SHA-256 content-hashed evidence source descriptor
 * compatible with `ctx.evidence`.
 * @module @moonweaveai/orsus-experimental-pack-science/connectors
 */

import type { Clock } from '@moonweaveai/orsus-util-time'
import type { ScienceSpec } from './config.ts'
import { PackScienceError } from './errors.ts'
import {
  createScienceEvidenceSource,
  hashPayload,
  hashSequence,
  hashStructure,
  parseFastaRecord,
  selectContentHash,
} from './evidence.ts'
import { ScienceHttpClient, type SleepFn } from './http.ts'
import {
  ChemblId,
  GalaxyDatasetId,
  GalaxyWorkflowId,
  NcbiId,
  NctId,
  PdbId,
  ReactomeStId,
  UniProtAccession,
  type AlphaFoldPredictionResult,
  type AlphaFoldStructureResult,
  type ChemblMoleculeResult,
  type ChemblSearchResult,
  type ClinicalTrialSearchResult,
  type ClinicalTrialStudyResult,
  type GalaxyDatasetResult,
  type GalaxyHistoriesResult,
  type GalaxyHistorySummary,
  type GalaxyToolsResult,
  type GalaxyToolSummary,
  type GalaxyWorkflowResult,
  type NcbiSearchResult,
  type NcbiSequenceResult,
  type NcbiSummaryResult,
  type PdbEntryResult,
  type PdbStructureResult,
  type ReactomePathwayResult,
  type ReactomeSearchResult,
  type ScienceConnectorsService,
  type ScienceHttpResponse,
  type ScienceTransport,
  type UniProtEntryResult,
  type UniProtHit,
  type UniProtSearchResult,
} from './types.ts'

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/
const PDB_ID_PATTERN = /^[A-Za-z0-9]{4}(?:_[A-Za-z0-9]{1,8})?$/
const CHEMBL_ID_PATTERN = /^CHEMBL\d+$/i
const REACTOME_ID_PATTERN = /^R-[A-Z]{3}-\d+(?:\.\d+)?$/i
const NCT_ID_PATTERN = /^NCT\d{8}$/i
const GALAXY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

const utf8 = new TextDecoder('utf-8', { fatal: false })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Options for {@link ScienceConnectorsServiceImpl}. */
export interface ScienceConnectorsOptions {
  /** Validated configuration spec produced by {@link resolveScienceConfig}. */
  readonly spec: ScienceSpec
  /** Network transport; defaults to Node `fetch`. */
  readonly transport?: ScienceTransport | undefined
  /** Clock source; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Sleep implementation for rate limiting and backoff. */
  readonly sleep?: SleepFn | undefined
}

function requireNonEmpty(label: string, value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new PackScienceError(`${label} must not be empty`, 'PACK_SCIENCE_INVALID_INPUT')
  return trimmed
}

function requirePattern(label: string, value: string, pattern: RegExp): string {
  const trimmed = requireNonEmpty(label, value)
  if (!pattern.test(trimmed)) {
    throw new PackScienceError(`${label} "${trimmed}" has an invalid syntax`, 'PACK_SCIENCE_INVALID_INPUT')
  }
  return trimmed
}

function resolveLimit(limit: number | undefined, spec: ScienceSpec): number {
  const resolved = limit ?? spec.defaultLimit
  if (!Number.isInteger(resolved) || resolved < 1 || resolved > spec.maxLimit) {
    throw new PackScienceError(`limit must be an integer between 1 and ${String(spec.maxLimit)}`, 'PACK_SCIENCE_INVALID_INPUT')
  }
  return resolved
}

function parseJsonBody(connector: string, body: Uint8Array): unknown {
  try {
    return JSON.parse(utf8.decode(body))
  } catch (error: unknown) {
    throw new PackScienceError(`failed to parse JSON response from "${connector}"`, 'PACK_SCIENCE_PARSE', { cause: error })
  }
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key]
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim())
}

function parseChemblMoleculeRecord(
  raw: Record<string, unknown>,
  url: string,
  retrievedAt: number,
): ChemblMoleculeResult {
  const rawId = readString(raw, 'molecule_chembl_id')
  if (rawId === undefined) {
    throw new PackScienceError('ChEMBL record is missing molecule_chembl_id', 'PACK_SCIENCE_PARSE')
  }
  const chemblId = ChemblId(rawId.toUpperCase())
  const structs = isRecord(raw.molecule_structures) ? raw.molecule_structures : undefined
  const props = isRecord(raw.molecule_properties) ? raw.molecule_properties : undefined
  const canonicalSmiles = structs !== undefined ? readString(structs, 'canonical_smiles') : undefined
  const standardInchiKey = structs !== undefined ? readString(structs, 'standard_inchi_key') : undefined
  const formula = props !== undefined ? readString(props, 'full_molformula') : undefined
  const molecularWeight = props !== undefined ? readNumber(props, 'full_mwt') : undefined
  const prefName = readString(raw, 'pref_name')
  const moleculeType = readString(raw, 'molecule_type')
  const maxPhase = readNumber(raw, 'max_phase')
  const structureHash = canonicalSmiles !== undefined
    ? hashStructure(canonicalSmiles).hash
    : hashPayload(JSON.stringify(raw))
  const excerptParts = [chemblId, prefName, formula, canonicalSmiles !== undefined ? `SMILES=${canonicalSmiles}` : undefined]
    .filter((part): part is string => part !== undefined)
  const evidence = createScienceEvidenceSource({
    connector: 'chembl',
    artifactKind: 'molecule',
    accession: chemblId,
    url,
    contentHash: structureHash,
    retrievedAt,
    section: canonicalSmiles !== undefined ? 'molecule/smiles' : 'molecule/chembl',
    excerpt: excerptParts.join(' | '),
  })
  return {
    chemblId,
    prefName,
    moleculeType,
    maxPhase,
    canonicalSmiles,
    standardInchiKey,
    formula,
    molecularWeight,
    structureHash,
    evidence,
  }
}

function parseClinicalTrialRecord(
  raw: Record<string, unknown>,
  url: string,
  retrievedAt: number,
  rawBytes?: Uint8Array,
): ClinicalTrialStudyResult {
  const protocol = isRecord(raw.protocolSection) ? raw.protocolSection : undefined
  const ident = protocol !== undefined && isRecord(protocol.identificationModule) ? protocol.identificationModule : undefined
  const status = protocol !== undefined && isRecord(protocol.statusModule) ? protocol.statusModule : undefined
  const design = protocol !== undefined && isRecord(protocol.designModule) ? protocol.designModule : undefined
  const conditionsMod = protocol !== undefined && isRecord(protocol.conditionsModule) ? protocol.conditionsModule : undefined
  const armsMod = protocol !== undefined && isRecord(protocol.armsInterventionsModule) ? protocol.armsInterventionsModule : undefined
  const rawNct = ident !== undefined ? readString(ident, 'nctId') : undefined
  const briefTitle = ident !== undefined ? readString(ident, 'briefTitle') : undefined
  if (rawNct === undefined || briefTitle === undefined) {
    throw new PackScienceError('ClinicalTrials.gov study payload lacks nctId or briefTitle', 'PACK_SCIENCE_PARSE')
  }
  const nctId = NctId(rawNct.toUpperCase())
  const overallStatus = (status !== undefined ? readString(status, 'overallStatus') : undefined) ?? 'UNKNOWN'
  const phases = design !== undefined ? readStringArray(design.phases) : []
  const enrollmentInfo = design !== undefined && isRecord(design.enrollmentInfo) ? design.enrollmentInfo : undefined
  const enrollmentCount = enrollmentInfo !== undefined ? readNumber(enrollmentInfo, 'count') : undefined
  const conditions = conditionsMod !== undefined ? readStringArray(conditionsMod.conditions) : []
  const rawInterventions = armsMod !== undefined && Array.isArray(armsMod.interventions) ? armsMod.interventions : []
  const interventions = rawInterventions
    .filter(isRecord)
    .map(item => readString(item, 'name'))
    .filter((name): name is string => name !== undefined)
  const contentHash = hashPayload(rawBytes ?? JSON.stringify(raw))
  const evidence = createScienceEvidenceSource({
    connector: 'clinicaltrials',
    artifactKind: 'study',
    accession: nctId,
    url,
    contentHash,
    retrievedAt,
    section: 'study/clinicaltrials',
    excerpt: `${nctId}: ${briefTitle} (${overallStatus})`,
  })
  return {
    nctId,
    briefTitle,
    overallStatus,
    phases,
    conditions,
    interventions,
    enrollmentCount,
    evidence,
  }
}

/**
 * Unified read-only implementation of all eight scientific connectors with SHA-256 evidence descriptors.
 */
export class ScienceConnectorsServiceImpl implements ScienceConnectorsService {
  private readonly spec: ScienceSpec
  private readonly http: ScienceHttpClient

  /**
   * @param options - validated spec, optional transport, clock, and sleep.
   */
  constructor(options: ScienceConnectorsOptions) {
    this.spec = options.spec
    this.http = new ScienceHttpClient(options)
  }

  /** @inheritdoc */
  dispose(): Promise<void> {
    return this.http.dispose()
  }

  /** @inheritdoc */
  async ncbiSearch(request: {
    readonly db: string
    readonly term: string
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<NcbiSearchResult> {
    const db = requirePattern('db', request.db, SAFE_ID_PATTERN)
    const term = requireNonEmpty('term', request.term)
    const limit = resolveLimit(request.limit, this.spec)
    const url = this.ncbiUrl('esearch.fcgi', { db, term, retmax: String(limit), retmode: 'json' })
    const { response, retrievedAt } = await this.http.get({ connector: 'ncbi-entrez', url, signal: request.signal })
    const payload = parseJsonBody('ncbi-entrez', response.body)
    const result = isRecord(payload) && isRecord(payload.esearchresult) ? payload.esearchresult : undefined
    if (result === undefined) throw new PackScienceError('NCBI esearch response missing esearchresult', 'PACK_SCIENCE_PARSE')
    const count = readNumber(result, 'count') ?? 0
    const ids = readStringArray(result.idlist).slice(0, limit).map(id => NcbiId(id))
    const evidence = createScienceEvidenceSource({
      connector: 'ncbi-entrez',
      artifactKind: 'record',
      accession: `${db}:${term}`,
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: `entrez/esearch/${db}`,
      excerpt: `NCBI ${db} search "${term}": ${String(count)} total, ${String(ids.length)} returned`,
    })
    return { db, term, count, ids, evidence }
  }

  /** @inheritdoc */
  async ncbiSummary(request: {
    readonly db: string
    readonly id: string
    readonly signal?: AbortSignal | undefined
  }): Promise<NcbiSummaryResult> {
    const db = requirePattern('db', request.db, SAFE_ID_PATTERN)
    const id = requirePattern('id', request.id, SAFE_ID_PATTERN)
    const url = this.ncbiUrl('esummary.fcgi', { db, id, retmode: 'json' })
    const { response, retrievedAt } = await this.http.get({ connector: 'ncbi-entrez', url, signal: request.signal })
    const payload = parseJsonBody('ncbi-entrez', response.body)
    const resultObj = isRecord(payload) && isRecord(payload.result) ? payload.result : undefined
    const doc = resultObj !== undefined && isRecord(resultObj[id]) ? resultObj[id] : undefined
    if (doc === undefined) throw new PackScienceError(`NCBI esummary response missing record for "${id}"`, 'PACK_SCIENCE_NOT_FOUND')
    const title = readString(doc, 'title') ?? readString(doc, 'caption') ?? id
    const organism = readString(doc, 'organism')
    const accessionVersion = readString(doc, 'accessionversion')
    const length = readNumber(doc, 'slen')
    const brandedId = NcbiId(id)
    const evidence = createScienceEvidenceSource({
      connector: 'ncbi-entrez',
      artifactKind: 'record',
      accession: accessionVersion ?? brandedId,
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: `entrez/esummary/${db}`,
      excerpt: `${accessionVersion ?? brandedId}: ${title}`,
    })
    return { db, id: brandedId, title, organism, accessionVersion, length, evidence }
  }

  /** @inheritdoc */
  async ncbiSequence(request: {
    readonly db: 'nuccore' | 'protein'
    readonly id: string
    readonly signal?: AbortSignal | undefined
  }): Promise<NcbiSequenceResult> {
    const db = request.db
    const id = requirePattern('id', request.id, SAFE_ID_PATTERN)
    const url = this.ncbiUrl('efetch.fcgi', { db, id, rettype: 'fasta', retmode: 'text' })
    const { response, retrievedAt } = await this.http.get({
      connector: 'ncbi-entrez',
      url,
      headers: { accept: 'text/plain' },
      signal: request.signal,
    })
    const parsed = parseFastaRecord(utf8.decode(response.body))
    const { sequence, hash: sequenceHash } = hashSequence(parsed.sequence)
    const brandedId = NcbiId(id)
    const evidence = createScienceEvidenceSource({
      connector: 'ncbi-entrez',
      artifactKind: 'sequence',
      accession: brandedId,
      url,
      contentHash: sequenceHash,
      retrievedAt,
      section: 'sequence/fasta',
      excerpt: `${parsed.header} (len=${String(sequence.length)}, sha256=${sequenceHash.slice(0, 12)})`,
    })
    return {
      db,
      id: brandedId,
      header: parsed.header,
      sequence,
      length: sequence.length,
      sequenceHash,
      evidence,
    }
  }

  /** @inheritdoc */
  async uniprotSearch(request: {
    readonly query: string
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<UniProtSearchResult> {
    const query = requireNonEmpty('query', request.query)
    const limit = resolveLimit(request.limit, this.spec)
    const params = new URLSearchParams({ query, format: 'json', size: String(limit) })
    const url = `${this.spec.baseUrls.uniprot}/uniprotkb/search?${params.toString()}`
    const { response, retrievedAt } = await this.http.get({
      connector: 'uniprot',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('uniprot', response.body)
    const results = isRecord(payload) && Array.isArray(payload.results) ? payload.results : undefined
    if (results === undefined) throw new PackScienceError('UniProt search response missing results array', 'PACK_SCIENCE_PARSE')
    const hits: UniProtHit[] = results.filter(isRecord).slice(0, limit).flatMap((entry) => {
      const accession = readString(entry, 'primaryAccession')
      if (accession === undefined) return []
      const entryId = readString(entry, 'uniProtkbId') ?? accession
      const proteinName = extractUniProtProteinName(entry) ?? entryId
      const organismObj = isRecord(entry.organism) ? entry.organism : undefined
      const organism = (organismObj !== undefined ? readString(organismObj, 'scientificName') : undefined) ?? 'Unknown'
      const seqObj = isRecord(entry.sequence) ? entry.sequence : undefined
      const sequenceLength = (seqObj !== undefined ? readNumber(seqObj, 'length') : undefined) ?? 0
      return [{ accession: UniProtAccession(accession), entryId, proteinName, organism, sequenceLength }]
    })
    const evidence = createScienceEvidenceSource({
      connector: 'uniprot',
      artifactKind: 'record',
      accession: query,
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: 'uniprot/search',
      excerpt: `UniProt search "${query}": ${String(hits.length)} hits`,
    })
    return { query, hits, evidence }
  }

  /** @inheritdoc */
  async uniprotEntry(request: {
    readonly accession: string
    readonly signal?: AbortSignal | undefined
  }): Promise<UniProtEntryResult> {
    const rawAcc = requirePattern('accession', request.accession, SAFE_ID_PATTERN).toUpperCase()
    const url = `${this.spec.baseUrls.uniprot}/uniprotkb/${encodeURIComponent(rawAcc)}.json`
    const { response, retrievedAt } = await this.http.get({
      connector: 'uniprot',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('uniprot', response.body)
    if (!isRecord(payload)) throw new PackScienceError('UniProt entry response must be a JSON object', 'PACK_SCIENCE_PARSE')
    const accession = UniProtAccession(readString(payload, 'primaryAccession') ?? rawAcc)
    const entryId = readString(payload, 'uniProtkbId') ?? accession
    const proteinName = extractUniProtProteinName(payload) ?? entryId
    const organismObj = isRecord(payload.organism) ? payload.organism : undefined
    const organism = (organismObj !== undefined ? readString(organismObj, 'scientificName') : undefined) ?? 'Unknown'
    const genes = Array.isArray(payload.genes)
      ? payload.genes
        .filter(isRecord)
        .map(g => (isRecord(g.geneName) ? readString(g.geneName, 'value') : undefined))
        .filter((name): name is string => name !== undefined)
      : []
    const seqObj = isRecord(payload.sequence) ? payload.sequence : undefined
    const rawSeq = seqObj !== undefined ? readString(seqObj, 'value') : undefined
    if (rawSeq === undefined) throw new PackScienceError(`UniProt entry "${accession}" missing sequence.value`, 'PACK_SCIENCE_PARSE')
    const { sequence, hash: sequenceHash } = hashSequence(rawSeq)
    const evidence = createScienceEvidenceSource({
      connector: 'uniprot',
      artifactKind: 'sequence',
      accession,
      url,
      contentHash: sequenceHash,
      retrievedAt,
      section: 'sequence/uniprot',
      excerpt: `${accession} (${entryId}, ${organism}): ${proteinName} (len=${String(sequence.length)})`,
    })
    return {
      accession,
      entryId,
      proteinName,
      organism,
      genes,
      sequence,
      length: sequence.length,
      sequenceHash,
      evidence,
    }
  }

  /** @inheritdoc */
  async pdbEntry(request: {
    readonly pdbId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<PdbEntryResult> {
    const rawId = requirePattern('pdbId', request.pdbId, PDB_ID_PATTERN).toUpperCase()
    const pdbId = PdbId(rawId)
    const url = `${this.spec.baseUrls.rcsbPdb}/entry/${encodeURIComponent(pdbId)}`
    const { response, retrievedAt } = await this.http.get({
      connector: 'rcsb-pdb',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('rcsb-pdb', response.body)
    if (!isRecord(payload)) throw new PackScienceError('RCSB PDB entry response must be a JSON object', 'PACK_SCIENCE_PARSE')
    const structObj = isRecord(payload.struct) ? payload.struct : undefined
    const title = (structObj !== undefined ? readString(structObj, 'title') : undefined) ?? pdbId
    const exptl = Array.isArray(payload.exptl) ? payload.exptl : []
    const methods = exptl
      .filter(isRecord)
      .map(item => readString(item, 'method'))
      .filter((m): m is string => m !== undefined)
    const infoObj = isRecord(payload.rcsb_entry_info) ? payload.rcsb_entry_info : undefined
    const resCombined: unknown = infoObj !== undefined && Array.isArray(infoObj.resolution_combined)
      ? infoObj.resolution_combined[0]
      : undefined
    const resolutionAngstrom = typeof resCombined === 'number' && Number.isFinite(resCombined) ? resCombined : undefined
    const accInfo = isRecord(payload.rcsb_accession_info) ? payload.rcsb_accession_info : undefined
    const releaseDate = accInfo !== undefined ? readString(accInfo, 'initial_release_date') : undefined
    const evidence = createScienceEvidenceSource({
      connector: 'rcsb-pdb',
      artifactKind: 'record',
      accession: pdbId,
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: 'structure/metadata',
      excerpt: `${pdbId}: ${title}${resolutionAngstrom !== undefined ? ` (${String(resolutionAngstrom)} A)` : ''}`,
    })
    return { pdbId, title, methods, resolutionAngstrom, releaseDate, evidence }
  }

  /** @inheritdoc */
  async pdbStructure(request: {
    readonly pdbId: string
    readonly format?: 'cif' | 'pdb' | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<PdbStructureResult> {
    const pdbId = PdbId(requirePattern('pdbId', request.pdbId, PDB_ID_PATTERN).toUpperCase())
    const format = request.format ?? 'cif'
    const url = `${this.spec.baseUrls.rcsbPdbFiles}/${encodeURIComponent(pdbId)}.${format}`
    const { response, retrievedAt } = await this.http.get({
      connector: 'rcsb-pdb',
      url,
      headers: { accept: 'text/plain' },
      signal: request.signal,
    })
    const { normalized: content, hash: structureHash } = hashStructure(utf8.decode(response.body))
    const bytes = Buffer.byteLength(content, 'utf8')
    const evidence = createScienceEvidenceSource({
      connector: 'rcsb-pdb',
      artifactKind: 'structure',
      accession: pdbId,
      url,
      contentHash: structureHash,
      retrievedAt,
      section: format === 'cif' ? 'structure/mmcif' : 'structure/pdb',
      excerpt: `${pdbId}.${format} (${String(bytes)} bytes, sha256=${structureHash.slice(0, 12)})`,
    })
    return { pdbId, format, content, bytes, structureHash, evidence }
  }

  /** @inheritdoc */
  async alphafoldPrediction(request: {
    readonly uniprotAccession: string
    readonly signal?: AbortSignal | undefined
  }): Promise<AlphaFoldPredictionResult> {
    const accession = UniProtAccession(requirePattern('uniprotAccession', request.uniprotAccession, SAFE_ID_PATTERN).toUpperCase())
    const url = `${this.spec.baseUrls.alphafoldDb}/prediction/${encodeURIComponent(accession)}`
    const { response, retrievedAt } = await this.http.get({
      connector: 'alphafold-db',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('alphafold-db', response.body)
    const first = Array.isArray(payload) && isRecord(payload[0]) ? payload[0] : isRecord(payload) ? payload : undefined
    if (first === undefined) throw new PackScienceError(`AlphaFold DB returned no prediction for "${accession}"`, 'PACK_SCIENCE_NOT_FOUND')
    const entryId = readString(first, 'entryId') ?? `AF-${accession}-F1`
    const latestVersion = readNumber(first, 'latestVersion') ?? 4
    const organism = readString(first, 'organismScientificName')
    const globalMetricValue = readNumber(first, 'globalMetricValue')
    const cifUrl = readString(first, 'cifUrl')
    if (cifUrl === undefined) throw new PackScienceError(`AlphaFold DB prediction "${entryId}" lacks cifUrl`, 'PACK_SCIENCE_PARSE')
    const pdbUrl = readString(first, 'pdbUrl')
    const rawSeq = readString(first, 'uniprotSequence')
    const sequenceHash = rawSeq !== undefined ? hashSequence(rawSeq).hash : undefined
    const contentHash = sequenceHash ?? hashPayload(response.body)
    const evidence = createScienceEvidenceSource({
      connector: 'alphafold-db',
      artifactKind: sequenceHash !== undefined ? 'sequence' : 'record',
      accession: entryId,
      url,
      contentHash,
      retrievedAt,
      section: sequenceHash !== undefined ? 'sequence/alphafold' : 'structure/alphafold-metadata',
      excerpt: `${entryId} v${String(latestVersion)}${globalMetricValue !== undefined ? ` (pLDDT=${String(globalMetricValue)})` : ''}`,
    })
    return {
      uniprotAccession: accession,
      entryId,
      latestVersion,
      organism,
      globalMetricValue,
      cifUrl,
      pdbUrl,
      sequenceHash,
      evidence,
    }
  }

  /** @inheritdoc */
  async alphafoldStructure(request: {
    readonly uniprotAccession: string
    readonly format?: 'cif' | 'pdb' | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<AlphaFoldStructureResult> {
    const format = request.format ?? 'cif'
    const prediction = await this.alphafoldPrediction({
      uniprotAccession: request.uniprotAccession,
      signal: request.signal,
    })
    const structureUrl = format === 'cif' ? prediction.cifUrl : prediction.pdbUrl
    if (structureUrl === undefined) {
      throw new PackScienceError(`AlphaFold DB prediction "${prediction.entryId}" has no ${format} URL`, 'PACK_SCIENCE_NOT_FOUND')
    }
    const { response, retrievedAt } = await this.http.get({
      connector: 'alphafold-db',
      url: structureUrl,
      headers: { accept: 'text/plain' },
      signal: request.signal,
    })
    const { normalized: content, hash: structureHash } = hashStructure(utf8.decode(response.body))
    const bytes = Buffer.byteLength(content, 'utf8')
    const evidence = createScienceEvidenceSource({
      connector: 'alphafold-db',
      artifactKind: 'structure',
      accession: prediction.entryId,
      url: structureUrl,
      contentHash: structureHash,
      retrievedAt,
      section: format === 'cif' ? 'structure/mmcif' : 'structure/pdb',
      excerpt: `${prediction.entryId}.${format} (${String(bytes)} bytes, sha256=${structureHash.slice(0, 12)})`,
    })
    return {
      uniprotAccession: prediction.uniprotAccession,
      entryId: prediction.entryId,
      format,
      content,
      bytes,
      structureHash,
      evidence,
    }
  }

  /** @inheritdoc */
  async chemblSearch(request: {
    readonly query: string
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<ChemblSearchResult> {
    const query = requireNonEmpty('query', request.query)
    const limit = resolveLimit(request.limit, this.spec)
    const params = new URLSearchParams({ q: query, limit: String(limit) })
    const url = `${this.spec.baseUrls.chembl}/molecule/search.json?${params.toString()}`
    const { response, retrievedAt } = await this.http.get({
      connector: 'chembl',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('chembl', response.body)
    const rawMolecules = isRecord(payload) && Array.isArray(payload.molecules) ? payload.molecules : undefined
    if (rawMolecules === undefined) throw new PackScienceError('ChEMBL search response missing molecules array', 'PACK_SCIENCE_PARSE')
    const molecules = rawMolecules
      .filter(isRecord)
      .slice(0, limit)
      .map((mol) => {
        const id = readString(mol, 'molecule_chembl_id') ?? 'UNKNOWN'
        const molUrl = `${this.spec.baseUrls.chembl}/molecule/${encodeURIComponent(id)}.json`
        return parseChemblMoleculeRecord(mol, molUrl, retrievedAt)
      })
    const evidence = createScienceEvidenceSource({
      connector: 'chembl',
      artifactKind: 'record',
      accession: query,
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: 'chembl/search',
      excerpt: `ChEMBL search "${query}": ${String(molecules.length)} molecules`,
    })
    return { query, molecules, evidence }
  }

  /** @inheritdoc */
  async chemblMolecule(request: {
    readonly chemblId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<ChemblMoleculeResult> {
    const chemblId = requirePattern('chemblId', request.chemblId, CHEMBL_ID_PATTERN).toUpperCase()
    const url = `${this.spec.baseUrls.chembl}/molecule/${encodeURIComponent(chemblId)}.json`
    const { response, retrievedAt } = await this.http.get({
      connector: 'chembl',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('chembl', response.body)
    if (!isRecord(payload)) throw new PackScienceError('ChEMBL molecule response must be a JSON object', 'PACK_SCIENCE_PARSE')
    return parseChemblMoleculeRecord(payload, url, retrievedAt)
  }

  /** @inheritdoc */
  async reactomeSearch(request: {
    readonly query: string
    readonly species?: string | undefined
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<ReactomeSearchResult> {
    const query = requireNonEmpty('query', request.query)
    const limit = resolveLimit(request.limit, this.spec)
    const params = new URLSearchParams({ query, types: 'Pathway' })
    const species = request.species?.trim()
    if (species !== undefined && species !== '') params.set('species', species)
    const url = `${this.spec.baseUrls.reactome}/search/query?${params.toString()}`
    const { response, retrievedAt } = await this.http.get({
      connector: 'reactome',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('reactome', response.body)
    const results = isRecord(payload) && Array.isArray(payload.results) ? payload.results : undefined
    if (results === undefined) throw new PackScienceError('Reactome search response missing results array', 'PACK_SCIENCE_PARSE')
    const pathways: ReactomePathwayResult[] = []
    for (const group of results) {
      if (!isRecord(group) || !Array.isArray(group.entries)) continue
      for (const entry of group.entries) {
        if (pathways.length >= limit) break
        if (!isRecord(entry)) continue
        const stIdRaw = readString(entry, 'stId')
        const nameRaw = readString(entry, 'name')
        if (stIdRaw === undefined || nameRaw === undefined) continue
        const stId = ReactomeStId(stIdRaw)
        const displayName = nameRaw.replace(/<[^>]+>/g, '')
        const sp = Array.isArray(entry.species) && typeof entry.species[0] === 'string' ? entry.species[0] : undefined
        const isInDisease = entry.isInDisease === true
        const summary = readString(entry, 'summation')?.replace(/<[^>]+>/g, '')
        const pathwayUrl = `${this.spec.baseUrls.reactome}/data/query/${encodeURIComponent(stId)}`
        const evidence = createScienceEvidenceSource({
          connector: 'reactome',
          artifactKind: 'pathway',
          accession: stId,
          url: pathwayUrl,
          contentHash: hashPayload(JSON.stringify(entry)),
          retrievedAt,
          section: 'pathway/reactome',
          excerpt: `${stId}: ${displayName}${sp !== undefined ? ` (${sp})` : ''}`,
        })
        pathways.push({ stId, displayName, species: sp, isInDisease, summary, evidence })
      }
      if (pathways.length >= limit) break
    }
    const evidence = createScienceEvidenceSource({
      connector: 'reactome',
      artifactKind: 'record',
      accession: query,
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: 'reactome/search',
      excerpt: `Reactome pathway search "${query}": ${String(pathways.length)} pathways`,
    })
    return { query, species: species || undefined, pathways, evidence }
  }

  /** @inheritdoc */
  async reactomePathway(request: {
    readonly stId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<ReactomePathwayResult> {
    const stId = ReactomeStId(requirePattern('stId', request.stId, REACTOME_ID_PATTERN).toUpperCase())
    const url = `${this.spec.baseUrls.reactome}/data/query/${encodeURIComponent(stId)}`
    const { response, retrievedAt } = await this.http.get({
      connector: 'reactome',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('reactome', response.body)
    if (!isRecord(payload)) throw new PackScienceError('Reactome pathway response must be a JSON object', 'PACK_SCIENCE_PARSE')
    const displayName = readString(payload, 'displayName') ?? stId
    const species = readString(payload, 'speciesName')
    const isInDisease = payload.isInDisease === true
    const summation = Array.isArray(payload.summation) && isRecord(payload.summation[0])
      ? readString(payload.summation[0], 'text')
      : undefined
    const evidence = createScienceEvidenceSource({
      connector: 'reactome',
      artifactKind: 'pathway',
      accession: stId,
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: 'pathway/reactome',
      excerpt: `${stId}: ${displayName}${species !== undefined ? ` (${species})` : ''}`,
    })
    return { stId, displayName, species, isInDisease, summary: summation, evidence }
  }

  /** @inheritdoc */
  async clinicalTrialsSearch(request: {
    readonly query: string
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<ClinicalTrialSearchResult> {
    const query = requireNonEmpty('query', request.query)
    const limit = resolveLimit(request.limit, this.spec)
    const params = new URLSearchParams({ 'query.term': query, pageSize: String(limit) })
    const url = `${this.spec.baseUrls.clinicaltrials}/studies?${params.toString()}`
    const { response, retrievedAt } = await this.http.get({
      connector: 'clinicaltrials',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('clinicaltrials', response.body)
    const rawStudies = isRecord(payload) && Array.isArray(payload.studies) ? payload.studies : undefined
    if (rawStudies === undefined) throw new PackScienceError('ClinicalTrials.gov search response missing studies array', 'PACK_SCIENCE_PARSE')
    const studies = rawStudies
      .filter(isRecord)
      .slice(0, limit)
      .map((study) => {
        const protocol = isRecord(study.protocolSection) ? study.protocolSection : undefined
        const ident = protocol !== undefined && isRecord(protocol.identificationModule) ? protocol.identificationModule : undefined
        const nct = (ident !== undefined ? readString(ident, 'nctId') : undefined) ?? 'UNKNOWN'
        const studyUrl = `${this.spec.baseUrls.clinicaltrials}/studies/${encodeURIComponent(nct)}`
        return parseClinicalTrialRecord(study, studyUrl, retrievedAt)
      })
    const evidence = createScienceEvidenceSource({
      connector: 'clinicaltrials',
      artifactKind: 'record',
      accession: query,
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: 'clinicaltrials/search',
      excerpt: `ClinicalTrials.gov search "${query}": ${String(studies.length)} studies`,
    })
    return { query, studies, evidence }
  }

  /** @inheritdoc */
  async clinicalTrialsStudy(request: {
    readonly nctId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<ClinicalTrialStudyResult> {
    const nctId = requirePattern('nctId', request.nctId, NCT_ID_PATTERN).toUpperCase()
    const url = `${this.spec.baseUrls.clinicaltrials}/studies/${encodeURIComponent(nctId)}`
    const { response, retrievedAt } = await this.http.get({
      connector: 'clinicaltrials',
      url,
      headers: { accept: 'application/json' },
      signal: request.signal,
    })
    const payload = parseJsonBody('clinicaltrials', response.body)
    if (!isRecord(payload)) throw new PackScienceError('ClinicalTrials.gov study response must be a JSON object', 'PACK_SCIENCE_PARSE')
    return parseClinicalTrialRecord(payload, url, retrievedAt, response.body)
  }

  /** @inheritdoc */
  async galaxyHistories(request?: {
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<GalaxyHistoriesResult> {
    const limit = resolveLimit(request?.limit, this.spec)
    const url = `${this.spec.baseUrls.galaxy}/api/histories`
    const { response, retrievedAt, payload } = await this.galaxyGet(url, request?.signal)
    if (!Array.isArray(payload)) throw new PackScienceError('Galaxy histories response must be a JSON array', 'PACK_SCIENCE_PARSE')
    const histories: GalaxyHistorySummary[] = payload.filter(isRecord).slice(0, limit).flatMap((item) => {
      const id = readString(item, 'id')
      const name = readString(item, 'name')
      if (id === undefined || name === undefined) return []
      return [{ id, name, deleted: item.deleted === true, updateTime: readString(item, 'update_time') }]
    })
    const evidence = createScienceEvidenceSource({
      connector: 'galaxy',
      artifactKind: 'record',
      accession: 'histories',
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: 'galaxy/histories',
      excerpt: `Galaxy histories: ${String(histories.length)} returned`,
    })
    return { histories, evidence }
  }

  /** @inheritdoc */
  async galaxyTools(request?: {
    readonly query?: string | undefined
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<GalaxyToolsResult> {
    const limit = resolveLimit(request?.limit, this.spec)
    const query = request?.query?.trim()
    const params = new URLSearchParams({ in_panel: 'false' })
    if (query !== undefined && query !== '') params.set('q', query)
    const url = `${this.spec.baseUrls.galaxy}/api/tools?${params.toString()}`
    const { response, retrievedAt, payload } = await this.galaxyGet(url, request?.signal)
    if (!Array.isArray(payload)) throw new PackScienceError('Galaxy tools response must be a JSON array', 'PACK_SCIENCE_PARSE')
    const needle = query?.toLowerCase()
    const tools: GalaxyToolSummary[] = payload
      .filter(isRecord)
      .flatMap((item) => {
        const id = readString(item, 'id')
        const name = readString(item, 'name')
        if (id === undefined || name === undefined) return []
        const description = readString(item, 'description')
        if (needle !== undefined && needle !== '') {
          const hay = `${id} ${name} ${description ?? ''}`.toLowerCase()
          if (!hay.includes(needle)) return []
        }
        return [{ id, name, version: readString(item, 'version'), description }]
      })
      .slice(0, limit)
    const evidence = createScienceEvidenceSource({
      connector: 'galaxy',
      artifactKind: 'record',
      accession: query || 'tools',
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: 'galaxy/tools',
      excerpt: `Galaxy tools${query ? ` "${query}"` : ''}: ${String(tools.length)} matched`,
    })
    return { query: query || undefined, tools, evidence }
  }

  /** @inheritdoc */
  async galaxyDataset(request: {
    readonly datasetId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<GalaxyDatasetResult> {
    const datasetId = GalaxyDatasetId(requirePattern('datasetId', request.datasetId, GALAXY_ID_PATTERN))
    const url = `${this.spec.baseUrls.galaxy}/api/datasets/${encodeURIComponent(datasetId)}`
    const { response, retrievedAt, payload } = await this.galaxyGet(url, request.signal)
    if (!isRecord(payload)) throw new PackScienceError('Galaxy dataset response must be a JSON object', 'PACK_SCIENCE_PARSE')
    const name = readString(payload, 'name') ?? datasetId
    const extension = readString(payload, 'extension') ?? 'data'
    const state = readString(payload, 'state') ?? 'unknown'
    const genomeBuild = readString(payload, 'genome_build')
    const fileSize = readNumber(payload, 'file_size')
    const sha256Candidate = extractGalaxySha256(payload)
    const contentHash = selectContentHash(sha256Candidate, response.body)
    const evidence = createScienceEvidenceSource({
      connector: 'galaxy',
      artifactKind: 'dataset',
      accession: datasetId,
      url,
      contentHash,
      retrievedAt,
      section: `galaxy/dataset/${extension}`,
      excerpt: `${datasetId}: ${name} (.${extension}, state=${state})`,
    })
    return {
      id: datasetId,
      name,
      extension,
      state,
      genomeBuild,
      fileSize,
      contentHash,
      evidence,
    }
  }

  /** @inheritdoc */
  async galaxyWorkflow(request: {
    readonly workflowId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<GalaxyWorkflowResult> {
    const workflowId = GalaxyWorkflowId(requirePattern('workflowId', request.workflowId, GALAXY_ID_PATTERN))
    const url = `${this.spec.baseUrls.galaxy}/api/workflows/${encodeURIComponent(workflowId)}`
    const { response, retrievedAt, payload } = await this.galaxyGet(url, request.signal)
    if (!isRecord(payload)) throw new PackScienceError('Galaxy workflow response must be a JSON object', 'PACK_SCIENCE_PARSE')
    const name = readString(payload, 'name') ?? workflowId
    const steps = isRecord(payload.steps) ? Object.keys(payload.steps).length : 0
    const annotation = readString(payload, 'annotation')
    const evidence = createScienceEvidenceSource({
      connector: 'galaxy',
      artifactKind: 'record',
      accession: workflowId,
      url,
      contentHash: hashPayload(response.body),
      retrievedAt,
      section: 'galaxy/workflow',
      excerpt: `${workflowId}: ${name} (${String(steps)} steps)`,
    })
    return {
      id: workflowId,
      name,
      stepCount: steps,
      annotation,
      evidence,
    }
  }

  private ncbiUrl(endpoint: string, params: Record<string, string>): string {
    const search = new URLSearchParams({
      ...params,
      tool: this.spec.ncbiTool,
      email: this.spec.contact,
    })
    return `${this.spec.baseUrls.ncbiEntrez}/${endpoint}?${search.toString()}`
  }

  private galaxyHeaders(): Record<string, string> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (this.spec.galaxyApiKey !== '') headers['x-api-key'] = this.spec.galaxyApiKey
    return headers
  }

  /**
   * Fetch one Galaxy API resource with the Galaxy headers and decode its JSON body.
   * @param url - full Galaxy API URL.
   * @param signal - optional cancellation signal.
   * @returns the response, its retrieval time, and the parsed body.
   */
  private async galaxyGet(
    url: string,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly response: ScienceHttpResponse; readonly retrievedAt: number; readonly payload: unknown }> {
    const { response, retrievedAt } = await this.http.get({
      connector: 'galaxy',
      url,
      headers: this.galaxyHeaders(),
      signal,
    })
    return { response, retrievedAt, payload: parseJsonBody('galaxy', response.body) }
  }
}

function extractUniProtProteinName(entry: Record<string, unknown>): string | undefined {
  const desc = isRecord(entry.proteinDescription) ? entry.proteinDescription : undefined
  const rec = desc !== undefined && isRecord(desc.recommendedName) ? desc.recommendedName : undefined
  const full = rec !== undefined && isRecord(rec.fullName) ? rec.fullName : undefined
  return full !== undefined ? readString(full, 'value') : undefined
}

function extractGalaxySha256(payload: Record<string, unknown>): string | undefined {
  if (!Array.isArray(payload.hashes)) return undefined
  for (const item of payload.hashes) {
    if (!isRecord(item)) continue
    const fn = readString(item, 'hash_function')
    const value = readString(item, 'hash_value')
    if (fn !== undefined && fn.toLowerCase() === 'sha-256' && value !== undefined) return value
  }
  return undefined
}
