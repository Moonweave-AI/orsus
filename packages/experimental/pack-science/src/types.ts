/**
 * Branded identifiers, connector records, transport port, and service contracts of the science pack.
 * @module @moonweaveai/cantilune-experimental-pack-science/types
 */

import { brandString, type Branded } from '@moonweaveai/cantilune-brand'
import type { ContentHash, SourceInput } from '@moonweaveai/cantilune-experimental-evidence'
import type { DutySpec, RoleRef, SkillRef } from '@moonweaveai/cantilune-experimental-resident/types'

/** Identifiers of the read-only scientific connectors served by this pack. */
export const SCIENCE_CONNECTORS = [
  'ncbi-entrez',
  'uniprot',
  'rcsb-pdb',
  'alphafold-db',
  'chembl',
  'reactome',
  'clinicaltrials',
  'galaxy',
] as const

/** One scientific connector id. */
export type ScienceConnectorId = (typeof SCIENCE_CONNECTORS)[number]

/**
 * Test whether a string names a supported scientific connector.
 * @param value - candidate connector identifier.
 * @returns `true` when `value` is a member of {@link SCIENCE_CONNECTORS}.
 */
export function isScienceConnectorId(value: string): value is ScienceConnectorId {
  return (SCIENCE_CONNECTORS as readonly string[]).includes(value)
}

/** Branded NCBI Entrez accession or UID. */
export type NcbiId = Branded<'NcbiId'>

/**
 * Brand an NCBI Entrez identifier or accession.
 * @param value - accession or numeric UID.
 * @returns the same string carrying the `NcbiId` brand.
 */
export function NcbiId(value: string): NcbiId {
  return brandString<NcbiId>(value)
}

/** Branded UniProtKB accession (for example `P69905`). */
export type UniProtAccession = Branded<'UniProtAccession'>

/**
 * Brand a UniProtKB accession.
 * @param value - canonical UniProt accession.
 * @returns the same string carrying the `UniProtAccession` brand.
 */
export function UniProtAccession(value: string): UniProtAccession {
  return brandString<UniProtAccession>(value)
}

/** Branded RCSB PDB entry identifier (for example `1CRN`). */
export type PdbId = Branded<'PdbId'>

/**
 * Brand an RCSB PDB entry identifier.
 * @param value - four-character PDB id or extended PDB id.
 * @returns the same string carrying the `PdbId` brand.
 */
export function PdbId(value: string): PdbId {
  return brandString<PdbId>(value)
}

/** Branded ChEMBL molecule identifier (for example `CHEMBL25`). */
export type ChemblId = Branded<'ChemblId'>

/**
 * Brand a ChEMBL identifier.
 * @param value - ChEMBL molecule identifier.
 * @returns the same string carrying the `ChemblId` brand.
 */
export function ChemblId(value: string): ChemblId {
  return brandString<ChemblId>(value)
}

/** Branded Reactome stable identifier (for example `R-HSA-109581`). */
export type ReactomeStId = Branded<'ReactomeStId'>

/**
 * Brand a Reactome stable identifier.
 * @param value - Reactome stable id.
 * @returns the same string carrying the `ReactomeStId` brand.
 */
export function ReactomeStId(value: string): ReactomeStId {
  return brandString<ReactomeStId>(value)
}

/** Branded ClinicalTrials.gov study identifier (for example `NCT00000102`). */
export type NctId = Branded<'NctId'>

/**
 * Brand a ClinicalTrials.gov NCT identifier.
 * @param value - NCT identifier.
 * @returns the same string carrying the `NctId` brand.
 */
export function NctId(value: string): NctId {
  return brandString<NctId>(value)
}

/** Branded Galaxy dataset identifier. */
export type GalaxyDatasetId = Branded<'GalaxyDatasetId'>

/**
 * Brand a Galaxy dataset identifier.
 * @param value - Galaxy encoded dataset id.
 * @returns the same string carrying the `GalaxyDatasetId` brand.
 */
export function GalaxyDatasetId(value: string): GalaxyDatasetId {
  return brandString<GalaxyDatasetId>(value)
}

/** Branded Galaxy workflow identifier. */
export type GalaxyWorkflowId = Branded<'GalaxyWorkflowId'>

/**
 * Brand a Galaxy workflow identifier.
 * @param value - Galaxy encoded workflow id.
 * @returns the same string carrying the `GalaxyWorkflowId` brand.
 */
export function GalaxyWorkflowId(value: string): GalaxyWorkflowId {
  return brandString<GalaxyWorkflowId>(value)
}

/**
 * Structured evidence source descriptor emitted by science connectors.
 * Satisfies {@link SourceInput} so callers can pass it directly to `ctx.evidence.addSource()`.
 */
export interface ScienceEvidenceSource extends SourceInput {
  /** Connector that retrieved the artifact. */
  readonly connector: ScienceConnectorId
  /** Artifact category whose content was hashed. */
  readonly artifactKind: 'sequence' | 'structure' | 'molecule' | 'pathway' | 'study' | 'dataset' | 'record'
  /** Source-native accession or identifier. */
  readonly accession: string
}

/** Outbound HTTP request passed to {@link ScienceTransport}. Read-only connectors allow `GET` only. */
export interface ScienceHttpRequest {
  /** HTTP method; only `GET` is permitted. */
  readonly method: 'GET'
  /** Target URL. */
  readonly url: string
  /** Request headers. */
  readonly headers: Readonly<Record<string, string>>
  /** Per-request abort signal combining caller cancellation and timeout. */
  readonly signal: AbortSignal
  /** Maximum response body size in bytes. */
  readonly maxBytes: number
}

/** Inbound HTTP response returned by {@link ScienceTransport}. */
export interface ScienceHttpResponse {
  /** HTTP status code. */
  readonly status: number
  /** Lowercased response headers. */
  readonly headers: Readonly<Record<string, string>>
  /** Response payload bytes. */
  readonly body: Uint8Array
}

/** Network transport abstraction so connector tests run keyless without live sockets. */
export interface ScienceTransport {
  /**
   * Perform one read-only HTTP request.
   * @param request - HTTP method, URL, headers, signal, and byte cap.
   * @returns status, headers, and raw bytes.
   */
  send(request: ScienceHttpRequest): Promise<ScienceHttpResponse>
}

/** Result of an NCBI Entrez `esearch` query. */
export interface NcbiSearchResult {
  /** Queried NCBI database (such as `nuccore`, `protein`, `gene`, `pubmed`). */
  readonly db: string
  /** Query term submitted to Entrez. */
  readonly term: string
  /** Total matching record count reported by Entrez. */
  readonly count: number
  /** Returned UID list capped by `limit`. */
  readonly ids: readonly NcbiId[]
  /** Evidence source descriptor for the search payload. */
  readonly evidence: ScienceEvidenceSource
}

/** Result of an NCBI Entrez `esummary` lookup. */
export interface NcbiSummaryResult {
  /** Queried NCBI database. */
  readonly db: string
  /** Requested identifier. */
  readonly id: NcbiId
  /** Title or caption field from the summary document. */
  readonly title: string
  /** Organism label when provided by Entrez. */
  readonly organism?: string | undefined
  /** Accession version string when provided by Entrez. */
  readonly accessionVersion?: string | undefined
  /** Sequence length when reported by Entrez. */
  readonly length?: number | undefined
  /** Evidence source descriptor for the summary payload. */
  readonly evidence: ScienceEvidenceSource
}

/** Result of an NCBI Entrez FASTA sequence fetch with its canonical SHA-256 hash. */
export interface NcbiSequenceResult {
  /** Queried NCBI database (`nuccore` or `protein`). */
  readonly db: string
  /** Requested identifier or accession. */
  readonly id: NcbiId
  /** FASTA definition line without leading `>`. */
  readonly header: string
  /** Normalized uppercase sequence without whitespace. */
  readonly sequence: string
  /** Residue or nucleotide count. */
  readonly length: number
  /** Lowercase SHA-256 digest of `sequence`. */
  readonly sequenceHash: ContentHash
  /** Evidence source descriptor whose `contentHash` equals `sequenceHash`. */
  readonly evidence: ScienceEvidenceSource
}

/** Compact UniProtKB search hit. */
export interface UniProtHit {
  /** Primary UniProtKB accession. */
  readonly accession: UniProtAccession
  /** Entry identifier (such as `HBA_HUMAN`). */
  readonly entryId: string
  /** Recommended protein name. */
  readonly proteinName: string
  /** Scientific organism name. */
  readonly organism: string
  /** Sequence length in amino acids. */
  readonly sequenceLength: number
}

/** Result of a UniProtKB search query. */
export interface UniProtSearchResult {
  /** Query string submitted to UniProtKB. */
  readonly query: string
  /** Matching entries capped by `limit`. */
  readonly hits: readonly UniProtHit[]
  /** Evidence source descriptor for the search response. */
  readonly evidence: ScienceEvidenceSource
}

/** Detailed UniProtKB entry with canonical sequence SHA-256 digest. */
export interface UniProtEntryResult {
  /** Primary UniProtKB accession. */
  readonly accession: UniProtAccession
  /** Entry identifier. */
  readonly entryId: string
  /** Recommended protein name. */
  readonly proteinName: string
  /** Scientific organism name. */
  readonly organism: string
  /** Primary gene symbols associated with the entry. */
  readonly genes: readonly string[]
  /** Normalized uppercase amino acid sequence. */
  readonly sequence: string
  /** Sequence length in residues. */
  readonly length: number
  /** Lowercase SHA-256 digest of `sequence`. */
  readonly sequenceHash: ContentHash
  /** Evidence source descriptor whose `contentHash` equals `sequenceHash`. */
  readonly evidence: ScienceEvidenceSource
}

/** Metadata record for one RCSB PDB entry. */
export interface PdbEntryResult {
  /** Uppercase PDB identifier. */
  readonly pdbId: PdbId
  /** Entry title. */
  readonly title: string
  /** Experimental method labels (such as `X-RAY DIFFRACTION`). */
  readonly methods: readonly string[]
  /** Combined resolution in Angstroms when reported. */
  readonly resolutionAngstrom?: number | undefined
  /** Initial release date string when reported. */
  readonly releaseDate?: string | undefined
  /** Evidence source descriptor for the metadata record. */
  readonly evidence: ScienceEvidenceSource
}

/** Coordinate structure file fetched from RCSB PDB with its exact SHA-256 digest. */
export interface PdbStructureResult {
  /** Uppercase PDB identifier. */
  readonly pdbId: PdbId
  /** File format fetched (`cif` or `pdb`). */
  readonly format: 'cif' | 'pdb'
  /** Exact UTF-8 structure text. */
  readonly content: string
  /** Byte length of the UTF-8 structure payload. */
  readonly bytes: number
  /** Lowercase SHA-256 digest of the canonical UTF-8 structure bytes. */
  readonly structureHash: ContentHash
  /** Evidence source descriptor whose `contentHash` equals `structureHash`. */
  readonly evidence: ScienceEvidenceSource
}

/** AlphaFold DB prediction metadata record with sequence SHA-256 when provided. */
export interface AlphaFoldPredictionResult {
  /** UniProt accession queried in AlphaFold DB. */
  readonly uniprotAccession: UniProtAccession
  /** AlphaFold model identifier (such as `AF-P69905-F1`). */
  readonly entryId: string
  /** Model version integer. */
  readonly latestVersion: number
  /** Scientific organism name when present. */
  readonly organism?: string | undefined
  /** Mean pLDDT confidence score when present. */
  readonly globalMetricValue?: number | undefined
  /** Canonical mmCIF download URL. */
  readonly cifUrl: string
  /** Canonical PDB download URL when present. */
  readonly pdbUrl?: string | undefined
  /** Canonical sequence SHA-256 digest when AlphaFold DB includes the sequence. */
  readonly sequenceHash?: ContentHash | undefined
  /** Evidence source descriptor for the prediction metadata or sequence. */
  readonly evidence: ScienceEvidenceSource
}

/** Downloaded AlphaFold DB structure file with its exact SHA-256 digest. */
export interface AlphaFoldStructureResult {
  /** UniProt accession queried in AlphaFold DB. */
  readonly uniprotAccession: UniProtAccession
  /** AlphaFold model identifier. */
  readonly entryId: string
  /** File format fetched (`cif` or `pdb`). */
  readonly format: 'cif' | 'pdb'
  /** Exact UTF-8 structure text. */
  readonly content: string
  /** Byte length of the structure payload. */
  readonly bytes: number
  /** Lowercase SHA-256 digest of the structure bytes. */
  readonly structureHash: ContentHash
  /** Evidence source descriptor whose `contentHash` equals `structureHash`. */
  readonly evidence: ScienceEvidenceSource
}

/** One ChEMBL molecule summary or full record. */
export interface ChemblMoleculeResult {
  /** ChEMBL molecule identifier. */
  readonly chemblId: ChemblId
  /** Preferred compound name when assigned. */
  readonly prefName?: string | undefined
  /** Molecule classification (such as `Small molecule`). */
  readonly moleculeType?: string | undefined
  /** Maximum clinical development phase (`0`–`4`) when reported. */
  readonly maxPhase?: number | undefined
  /** Canonical SMILES string when available. */
  readonly canonicalSmiles?: string | undefined
  /** Standard InChIKey when available. */
  readonly standardInchiKey?: string | undefined
  /** Molecular formula when available. */
  readonly formula?: string | undefined
  /** Full molecular weight when available. */
  readonly molecularWeight?: number | undefined
  /** Lowercase SHA-256 digest of canonical SMILES (or canonical record JSON when SMILES is absent). */
  readonly structureHash: ContentHash
  /** Evidence source descriptor whose `contentHash` equals `structureHash`. */
  readonly evidence: ScienceEvidenceSource
}

/** Result of a ChEMBL molecule search. */
export interface ChemblSearchResult {
  /** Search query string. */
  readonly query: string
  /** Matching molecules capped by `limit`. */
  readonly molecules: readonly ChemblMoleculeResult[]
  /** Evidence source descriptor for the search response. */
  readonly evidence: ScienceEvidenceSource
}

/** One Reactome pathway record. */
export interface ReactomePathwayResult {
  /** Reactome stable identifier. */
  readonly stId: ReactomeStId
  /** Pathway display name. */
  readonly displayName: string
  /** Species name when present. */
  readonly species?: string | undefined
  /** Whether the pathway is annotated as a disease pathway. */
  readonly isInDisease: boolean
  /** Summary text when present. */
  readonly summary?: string | undefined
  /** Evidence source descriptor for the pathway record. */
  readonly evidence: ScienceEvidenceSource
}

/** Result of a Reactome pathway search. */
export interface ReactomeSearchResult {
  /** Search query string. */
  readonly query: string
  /** Optional species filter applied. */
  readonly species?: string | undefined
  /** Matching pathways capped by `limit`. */
  readonly pathways: readonly ReactomePathwayResult[]
  /** Evidence source descriptor for the search response. */
  readonly evidence: ScienceEvidenceSource
}

/** One ClinicalTrials.gov v2 study record. */
export interface ClinicalTrialStudyResult {
  /** NCT study identifier. */
  readonly nctId: NctId
  /** Brief study title. */
  readonly briefTitle: string
  /** Overall recruitment or completion status. */
  readonly overallStatus: string
  /** Clinical phases reported for the study. */
  readonly phases: readonly string[]
  /** Conditions or diseases studied. */
  readonly conditions: readonly string[]
  /** Intervention names listed in the protocol. */
  readonly interventions: readonly string[]
  /** Target or actual enrollment count when reported. */
  readonly enrollmentCount?: number | undefined
  /** Evidence source descriptor for the study record. */
  readonly evidence: ScienceEvidenceSource
}

/** Result of a ClinicalTrials.gov v2 search. */
export interface ClinicalTrialSearchResult {
  /** Search query term. */
  readonly query: string
  /** Matching studies capped by `limit`. */
  readonly studies: readonly ClinicalTrialStudyResult[]
  /** Evidence source descriptor for the search response. */
  readonly evidence: ScienceEvidenceSource
}

/** Read-only summary of one Galaxy history. */
export interface GalaxyHistorySummary {
  /** Galaxy history identifier. */
  readonly id: string
  /** History name. */
  readonly name: string
  /** Whether the history is deleted. */
  readonly deleted: boolean
  /** ISO update timestamp when present. */
  readonly updateTime?: string | undefined
}

/** Result of listing Galaxy histories. */
export interface GalaxyHistoriesResult {
  /** Matching histories capped by `limit`. */
  readonly histories: readonly GalaxyHistorySummary[]
  /** Evidence source descriptor for the response. */
  readonly evidence: ScienceEvidenceSource
}

/** Read-only summary of one Galaxy tool. */
export interface GalaxyToolSummary {
  /** Galaxy tool identifier. */
  readonly id: string
  /** Tool display name. */
  readonly name: string
  /** Tool version string when present. */
  readonly version?: string | undefined
  /** Tool description when present. */
  readonly description?: string | undefined
}

/** Result of listing Galaxy tools. */
export interface GalaxyToolsResult {
  /** Optional substring filter applied. */
  readonly query?: string | undefined
  /** Matching tools capped by `limit`. */
  readonly tools: readonly GalaxyToolSummary[]
  /** Evidence source descriptor for the response. */
  readonly evidence: ScienceEvidenceSource
}

/** Read-only metadata of one Galaxy dataset with SHA-256 content hash. */
export interface GalaxyDatasetResult {
  /** Galaxy dataset identifier. */
  readonly id: GalaxyDatasetId
  /** Dataset display name. */
  readonly name: string
  /** File format extension (such as `fastq`, `bam`, `tabular`). */
  readonly extension: string
  /** Execution state (such as `ok`, `running`, `error`). */
  readonly state: string
  /** Genome build label when present. */
  readonly genomeBuild?: string | undefined
  /** File size in bytes when reported. */
  readonly fileSize?: number | undefined
  /** SHA-256 digest of the dataset payload (server-reported SHA-256 when valid, otherwise canonical record digest). */
  readonly contentHash: ContentHash
  /** Evidence source descriptor for the dataset metadata. */
  readonly evidence: ScienceEvidenceSource
}

/** Read-only metadata of one Galaxy workflow. */
export interface GalaxyWorkflowResult {
  /** Galaxy workflow identifier. */
  readonly id: GalaxyWorkflowId
  /** Workflow display name. */
  readonly name: string
  /** Number of steps declared in the workflow. */
  readonly stepCount: number
  /** Annotation text when present. */
  readonly annotation?: string | undefined
  /** Evidence source descriptor for the workflow record. */
  readonly evidence: ScienceEvidenceSource
}

/** Unified read-only service over all eight scientific connectors. */
export interface ScienceConnectorsService {
  /**
   * Search an NCBI Entrez database (`nuccore`, `protein`, `gene`, `pubmed`, etc.).
   * @param request - database name, search term, optional limit and abort signal.
   * @returns total hit count, UIDs, and evidence descriptor.
   */
  ncbiSearch(request: {
    readonly db: string
    readonly term: string
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<NcbiSearchResult>
  /**
   * Fetch a document summary from NCBI Entrez.
   * @param request - database name, UID/accession, and optional abort signal.
   * @returns summary metadata and evidence descriptor.
   */
  ncbiSummary(request: {
    readonly db: string
    readonly id: string
    readonly signal?: AbortSignal | undefined
  }): Promise<NcbiSummaryResult>
  /**
   * Fetch a FASTA sequence from NCBI Entrez and compute its canonical SHA-256 hash.
   * @param request - sequence database (`nuccore` or `protein`), accession/UID, and optional signal.
   * @returns parsed sequence, SHA-256 hash, and evidence descriptor.
   */
  ncbiSequence(request: {
    readonly db: 'nuccore' | 'protein'
    readonly id: string
    readonly signal?: AbortSignal | undefined
  }): Promise<NcbiSequenceResult>
  /**
   * Search UniProtKB entries.
   * @param request - UniProt query string, optional limit and abort signal.
   * @returns compact hits and evidence descriptor.
   */
  uniprotSearch(request: {
    readonly query: string
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<UniProtSearchResult>
  /**
   * Fetch one UniProtKB entry and compute its canonical amino acid sequence SHA-256 hash.
   * @param request - UniProt accession and optional signal.
   * @returns protein entry, sequence SHA-256, and evidence descriptor.
   */
  uniprotEntry(request: {
    readonly accession: string
    readonly signal?: AbortSignal | undefined
  }): Promise<UniProtEntryResult>
  /**
   * Fetch metadata for one RCSB PDB structure entry.
   * @param request - PDB identifier and optional signal.
   * @returns structure metadata and evidence descriptor.
   */
  pdbEntry(request: {
    readonly pdbId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<PdbEntryResult>
  /**
   * Fetch an mmCIF or PDB structure coordinate file from RCSB PDB and compute its SHA-256 hash.
   * @param request - PDB identifier, format (`cif` default or `pdb`), and optional signal.
   * @returns structure text, byte count, SHA-256 hash, and evidence descriptor.
   */
  pdbStructure(request: {
    readonly pdbId: string
    readonly format?: 'cif' | 'pdb' | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<PdbStructureResult>
  /**
   * Fetch AlphaFold DB prediction metadata for a UniProt accession.
   * @param request - UniProt accession and optional signal.
   * @returns model metadata, download URLs, sequence SHA-256 if available, and evidence descriptor.
   */
  alphafoldPrediction(request: {
    readonly uniprotAccession: string
    readonly signal?: AbortSignal | undefined
  }): Promise<AlphaFoldPredictionResult>
  /**
   * Download the predicted AlphaFold DB structure file (`cif` or `pdb`) and compute its SHA-256 hash.
   * @param request - UniProt accession, format (`cif` default or `pdb`), and optional signal.
   * @returns structure text, byte count, SHA-256 hash, and evidence descriptor.
   */
  alphafoldStructure(request: {
    readonly uniprotAccession: string
    readonly format?: 'cif' | 'pdb' | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<AlphaFoldStructureResult>
  /**
   * Search molecules in ChEMBL.
   * @param request - query string, optional limit and signal.
   * @returns matching molecules with structure hashes and evidence descriptor.
   */
  chemblSearch(request: {
    readonly query: string
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<ChemblSearchResult>
  /**
   * Fetch one molecule record from ChEMBL by identifier.
   * @param request - ChEMBL id and optional signal.
   * @returns molecule metadata, canonical SMILES SHA-256, and evidence descriptor.
   */
  chemblMolecule(request: {
    readonly chemblId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<ChemblMoleculeResult>
  /**
   * Search biological pathways in Reactome.
   * @param request - query string, optional species filter, limit, and signal.
   * @returns matching pathways and evidence descriptor.
   */
  reactomeSearch(request: {
    readonly query: string
    readonly species?: string | undefined
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<ReactomeSearchResult>
  /**
   * Fetch one Reactome pathway record by stable identifier.
   * @param request - Reactome stable identifier and optional signal.
   * @returns pathway details and evidence descriptor.
   */
  reactomePathway(request: {
    readonly stId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<ReactomePathwayResult>
  /**
   * Search studies in ClinicalTrials.gov API v2.
   * @param request - search query, optional limit and signal.
   * @returns matching studies and evidence descriptor.
   */
  clinicalTrialsSearch(request: {
    readonly query: string
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<ClinicalTrialSearchResult>
  /**
   * Fetch one study record from ClinicalTrials.gov API v2 by NCT identifier.
   * @param request - NCT id and optional signal.
   * @returns study details and evidence descriptor.
   */
  clinicalTrialsStudy(request: {
    readonly nctId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<ClinicalTrialStudyResult>
  /**
   * List accessible Galaxy histories (read-only).
   * @param request - optional limit and signal.
   * @returns history summaries and evidence descriptor.
   */
  galaxyHistories(request?: {
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<GalaxyHistoriesResult>
  /**
   * List or filter available Galaxy tools (read-only).
   * @param request - optional query filter, limit, and signal.
   * @returns tool summaries and evidence descriptor.
   */
  galaxyTools(request?: {
    readonly query?: string | undefined
    readonly limit?: number | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<GalaxyToolsResult>
  /**
   * Fetch read-only metadata for a Galaxy dataset and record its SHA-256 content hash.
   * @param request - Galaxy dataset id and optional signal.
   * @returns dataset metadata, content hash, and evidence descriptor.
   */
  galaxyDataset(request: {
    readonly datasetId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<GalaxyDatasetResult>
  /**
   * Fetch read-only metadata for a Galaxy workflow.
   * @param request - Galaxy workflow id and optional signal.
   * @returns workflow summary and evidence descriptor.
   */
  galaxyWorkflow(request: {
    readonly workflowId: string
    readonly signal?: AbortSignal | undefined
  }): Promise<GalaxyWorkflowResult>
  /**
   * Abort all in-flight connector requests and prevent future calls.
   * @returns resolution once active requests have been signaled.
   */
  dispose(): Promise<void>
}

/** Reusable scientific resident role template exported by the pack. */
export interface ScienceRoleTemplate {
  /** Stable kebab-case template identifier. */
  readonly id: string
  /** Role reference compatible with resident charters. */
  readonly role: RoleRef
  /** Brief description of the scientific scope and boundaries. */
  readonly summary: string
  /** Skills bundled by this pack that the role relies on. */
  readonly skills: readonly SkillRef[]
  /** Science connectors enabled for this role. */
  readonly connectors: readonly ScienceConnectorId[]
  /** Recommended verifiers invoked before accepting claims. */
  readonly verifiers: readonly string[]
}

/** Reusable scientific duty template compatible with `DutySpec`. */
export interface ScienceDutyTemplate {
  /** Stable kebab-case template identifier. */
  readonly id: string
  /** Target role template identifier. */
  readonly roleTemplateId: string
  /** Complete resident duty specification. */
  readonly duty: DutySpec
}
