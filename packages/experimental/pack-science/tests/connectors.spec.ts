import { describe, expect, it } from 'vitest'
import { hashContent, sourceIdOf, type EvidenceService, type SourceInput, type SourceRecord } from '@moonweaveai/cantilune-experimental-evidence'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import {
  createFetchScienceTransport,
  PackScienceError,
  recordScienceEvidence,
  resolveScienceConfig,
  ScienceConnectorsServiceImpl,
  toEvidenceSourceInput,
  type ScienceHttpRequest,
  type ScienceHttpResponse,
  type ScienceTransport,
} from '../src/index.ts'

const encoder = new TextEncoder()

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): ScienceHttpResponse {
  return { status, headers: { 'content-type': 'application/json', ...headers }, body: encoder.encode(JSON.stringify(body)) }
}

function textResp(body: string, status = 200, headers: Record<string, string> = {}): ScienceHttpResponse {
  return { status, headers: { 'content-type': 'text/plain', ...headers }, body: encoder.encode(body) }
}

const DEFAULT_LOCATOR_POLICY = {
  maxChars: 2048,
  agentPathPrefixes: ['/workspace'],
  sensitiveParams: ['access_token', 'api_key', 'apikey', 'key', 'secret', 'token'],
}

describe('science pack read-only connectors and evidence hashing', () => {
  it('fetches all eight scientific databases and produces ctx.evidence-compatible SHA-256 descriptors', async () => {
    const requests: ScienceHttpRequest[] = []
    const fasta = '>NP_000509.1 hemoglobin subunit alpha [Homo sapiens]\nMVLSPADKTN\nVKAAWGKVGA\n'
    const mmcif = 'data_1CRN\r\n_entry.id 1CRN\r\nATOM 1 N MET A 1 1.0 2.0 3.0\r\n'
    const afPdb = 'ATOM      1  N   MET A   1       0.000   0.000   0.000  1.00 95.00           N\n'
    const galaxySha = 'a'.repeat(64)

    const transport: ScienceTransport = {
      async send(req) {
        requests.push(req)
        if (req.url.includes('esearch.fcgi')) return jsonResp({ esearchresult: { count: '2', idlist: ['4504327', '12345'] } })
        if (req.url.includes('esummary.fcgi')) {
          return jsonResp({ result: { '4504327': { title: 'hemoglobin subunit alpha', organism: 'Homo sapiens', accessionversion: 'NP_000509.1', slen: 142 } } })
        }
        if (req.url.includes('efetch.fcgi')) return textResp(fasta)
        if (req.url.includes('/uniprotkb/search')) {
          return jsonResp({
            results: [{
              primaryAccession: 'P69905',
              uniProtkbId: 'HBA_HUMAN',
              proteinDescription: { recommendedName: { fullName: { value: 'Hemoglobin subunit alpha' } } },
              organism: { scientificName: 'Homo sapiens' },
              sequence: { length: 142 },
            }],
          })
        }
        if (req.url.includes('/uniprotkb/P69905.json')) {
          return jsonResp({
            primaryAccession: 'P69905',
            uniProtkbId: 'HBA_HUMAN',
            proteinDescription: { recommendedName: { fullName: { value: 'Hemoglobin subunit alpha' } } },
            organism: { scientificName: 'Homo sapiens' },
            genes: [{ geneName: { value: 'HBA1' } }],
            sequence: { value: 'MVLSPADKTNVKAAWGKVGA' },
          })
        }
        if (req.url.includes('/rest/v1/core/entry/1CRN')) {
          return jsonResp({
            struct: { title: 'WATER STRUCTURE OF A HYDROPHOBIC PROTEIN AT ATOMIC RESOLUTION' },
            exptl: [{ method: 'X-RAY DIFFRACTION' }],
            rcsb_entry_info: { resolution_combined: [1.5] },
            rcsb_accession_info: { initial_release_date: '1981-04-30T00:00:00Z' },
          })
        }
        if (req.url.endsWith('/1CRN.cif')) return textResp(mmcif)
        if (req.url.includes('/api/prediction/P69905')) {
          return jsonResp([{
            entryId: 'AF-P69905-F1',
            latestVersion: 4,
            organismScientificName: 'Homo sapiens',
            globalMetricValue: 94.2,
            cifUrl: 'https://alphafold.ebi.ac.uk/files/AF-P69905-F1-model_v4.cif',
            pdbUrl: 'https://alphafold.ebi.ac.uk/files/AF-P69905-F1-model_v4.pdb',
            uniprotSequence: 'MVLSPADKTNVKAAWGKVGA',
          }])
        }
        if (req.url.endsWith('AF-P69905-F1-model_v4.pdb')) return textResp(afPdb)
        if (req.url.includes('/molecule/search.json')) {
          return jsonResp({
            molecules: [{
              molecule_chembl_id: 'CHEMBL25',
              pref_name: 'ASPIRIN',
              molecule_type: 'Small molecule',
              max_phase: 4,
              molecule_structures: { canonical_smiles: 'CC(=O)Oc1ccccc1C(=O)O', standard_inchi_key: 'BSYNRYMUTXBXSQ-UHFFFAOYSA-N' },
              molecule_properties: { full_molformula: 'C9H8O4', full_mwt: '180.16' },
            }],
          })
        }
        if (req.url.includes('/molecule/CHEMBL25.json')) {
          return jsonResp({
            molecule_chembl_id: 'CHEMBL25',
            pref_name: 'ASPIRIN',
            molecule_type: 'Small molecule',
            max_phase: 4,
            molecule_structures: { canonical_smiles: 'CC(=O)Oc1ccccc1C(=O)O', standard_inchi_key: 'BSYNRYMUTXBXSQ-UHFFFAOYSA-N' },
            molecule_properties: { full_molformula: 'C9H8O4', full_mwt: '180.16' },
          })
        }
        if (req.url.includes('/search/query')) {
          return jsonResp({
            results: [{
              entries: [{
                stId: 'R-HSA-109581',
                name: '<span>Apoptosis</span>',
                species: ['Homo sapiens'],
                isInDisease: false,
                summation: 'Programmed <b>cell death</b>.',
              }],
            }],
          })
        }
        if (req.url.includes('/data/query/R-HSA-109581')) {
          return jsonResp({
            displayName: 'Apoptosis',
            speciesName: 'Homo sapiens',
            isInDisease: false,
            summation: [{ text: 'Programmed cell death pathway.' }],
          })
        }
        if (req.url.includes('/api/v2/studies?')) {
          return jsonResp({
            studies: [{
              protocolSection: {
                identificationModule: { nctId: 'NCT00000102', briefTitle: 'Congenital Adrenal Hyperplasia Study' },
                statusModule: { overallStatus: 'COMPLETED' },
                designModule: { phases: ['PHASE1'], enrollmentInfo: { count: 40 } },
                conditionsModule: { conditions: ['Congenital Adrenal Hyperplasia'] },
                armsInterventionsModule: { interventions: [{ name: 'Nifedipine' }] },
              },
            }],
          })
        }
        if (req.url.includes('/api/v2/studies/NCT00000102')) {
          return jsonResp({
            protocolSection: {
              identificationModule: { nctId: 'NCT00000102', briefTitle: 'Congenital Adrenal Hyperplasia Study' },
              statusModule: { overallStatus: 'COMPLETED' },
              designModule: { phases: ['PHASE1'], enrollmentInfo: { count: 40 } },
              conditionsModule: { conditions: ['Congenital Adrenal Hyperplasia'] },
              armsInterventionsModule: { interventions: [{ name: 'Nifedipine' }] },
            },
          })
        }
        if (req.url.endsWith('/api/histories')) {
          return jsonResp([{ id: 'hist-1', name: 'RNA-seq run', deleted: false, update_time: '2026-12-01T00:00:00Z' }])
        }
        if (req.url.includes('/api/tools')) {
          return jsonResp([
            { id: 'toolshed/deseq2', name: 'DESeq2', version: '2.11.40', description: 'Differential expression' },
            { id: 'toolshed/fastqc', name: 'FastQC', version: '0.74', description: 'Read quality control' },
          ])
        }
        if (req.url.endsWith('/api/datasets/f2db41e1fa331b3e')) {
          return jsonResp({
            name: 'counts.tabular',
            extension: 'tabular',
            state: 'ok',
            genome_build: 'hg38',
            file_size: 4096,
            hashes: [{ hash_function: 'SHA-256', hash_value: galaxySha }],
          })
        }
        if (req.url.endsWith('/api/workflows/wf-1234')) {
          return jsonResp({ name: 'Single-cell QC', annotation: 'Scanpy workflow', steps: { '0': {}, '1': {} } })
        }
        return jsonResp({ error: 'unexpected url', url: req.url }, 404)
      },
    }

    const spec = resolveScienceConfig({
      contact: 'lab@example.org',
      galaxyApiKey: 'galaxy-secret-key',
      minIntervalMs: {
        'ncbi-entrez': 0, uniprot: 0, 'rcsb-pdb': 0, 'alphafold-db': 0,
        chembl: 0, reactome: 0, clinicaltrials: 0, galaxy: 0,
      },
    })
    const service = new ScienceConnectorsServiceImpl({
      spec,
      transport,
      clock: { ...systemClock, now: () => new Date(1_764_900_000_000) },
    })

    const ncbiSearch = await service.ncbiSearch({ db: 'protein', term: 'hemoglobin' })
    expect(ncbiSearch.ids).toEqual(['4504327', '12345'])
    const ncbiSummary = await service.ncbiSummary({ db: 'protein', id: '4504327' })
    expect(ncbiSummary.accessionVersion).toBe('NP_000509.1')
    const ncbiSeq = await service.ncbiSequence({ db: 'protein', id: 'NP_000509.1' })
    expect(ncbiSeq.sequence).toBe('MVLSPADKTNVKAAWGKVGA')
    expect(ncbiSeq.sequenceHash).toBe(hashContent('MVLSPADKTNVKAAWGKVGA'))
    expect(ncbiSeq.evidence.contentHash).toBe(ncbiSeq.sequenceHash)

    const upSearch = await service.uniprotSearch({ query: 'HBA_HUMAN' })
    expect(upSearch.hits[0]?.accession).toBe('P69905')
    const upEntry = await service.uniprotEntry({ accession: 'p69905' })
    expect(upEntry.sequenceHash).toBe(ncbiSeq.sequenceHash)
    expect(upEntry.genes).toEqual(['HBA1'])

    const pdbEntry = await service.pdbEntry({ pdbId: '1crn' })
    expect(pdbEntry.resolutionAngstrom).toBe(1.5)
    const pdbStruct = await service.pdbStructure({ pdbId: '1crn', format: 'cif' })
    expect(pdbStruct.structureHash).toBe(hashContent(mmcif.replaceAll('\r\n', '\n')))
    expect(pdbStruct.evidence.section).toBe('structure/mmcif')

    const afPred = await service.alphafoldPrediction({ uniprotAccession: 'P69905' })
    expect(afPred.entryId).toBe('AF-P69905-F1')
    expect(afPred.sequenceHash).toBe(ncbiSeq.sequenceHash)
    const afStruct = await service.alphafoldStructure({ uniprotAccession: 'P69905', format: 'pdb' })
    expect(afStruct.structureHash).toBe(hashContent(afPdb))

    const chemblSearch = await service.chemblSearch({ query: 'aspirin' })
    expect(chemblSearch.molecules[0]?.chemblId).toBe('CHEMBL25')
    const chemblMol = await service.chemblMolecule({ chemblId: 'chembl25' })
    expect(chemblMol.structureHash).toBe(hashContent('CC(=O)Oc1ccccc1C(=O)O'))

    const reactSearch = await service.reactomeSearch({ query: 'apoptosis', species: 'Homo sapiens' })
    expect(reactSearch.pathways[0]?.displayName).toBe('Apoptosis')
    const reactPathway = await service.reactomePathway({ stId: 'R-HSA-109581' })
    expect(reactPathway.summary).toBe('Programmed cell death pathway.')

    const ctSearch = await service.clinicalTrialsSearch({ query: 'adrenal' })
    expect(ctSearch.studies[0]?.nctId).toBe('NCT00000102')
    const ctStudy = await service.clinicalTrialsStudy({ nctId: 'nct00000102' })
    expect(ctStudy.interventions).toEqual(['Nifedipine'])

    const histories = await service.galaxyHistories()
    expect(histories.histories[0]?.name).toBe('RNA-seq run')
    const tools = await service.galaxyTools({ query: 'deseq' })
    expect(tools.tools.map(t => t.name)).toEqual(['DESeq2'])
    const dataset = await service.galaxyDataset({ datasetId: 'f2db41e1fa331b3e' })
    expect(dataset.contentHash).toBe(galaxySha)
    expect(dataset.evidence.locator).not.toContain('galaxy-secret-key')
    const workflow = await service.galaxyWorkflow({ workflowId: 'wf-1234' })
    expect(workflow.stepCount).toBe(2)

    // Galaxy requests carry x-api-key header, never in URL query params.
    const galaxyRequests = requests.filter(r => r.url.includes('usegalaxy.org'))
    expect(galaxyRequests.length).toBe(4)
    for (const req of galaxyRequests) {
      expect(req.method).toBe('GET')
      expect(req.headers['x-api-key']).toBe('galaxy-secret-key')
      expect(req.url).not.toContain('galaxy-secret-key')
    }

    // Every emitted ScienceEvidenceSource validates cleanly against ctx.evidence locator rules and recordScienceEvidence.
    const descriptors = [
      ncbiSearch.evidence, ncbiSummary.evidence, ncbiSeq.evidence,
      upSearch.evidence, upEntry.evidence,
      pdbEntry.evidence, pdbStruct.evidence,
      afPred.evidence, afStruct.evidence,
      chemblSearch.evidence, chemblMol.evidence,
      reactSearch.evidence, reactPathway.evidence,
      ctSearch.evidence, ctStudy.evidence,
      histories.evidence, tools.evidence, dataset.evidence, workflow.evidence,
    ]
    const recordedInputs: SourceInput[] = []
    const fakeEvidence: Pick<EvidenceService, 'addSource'> = {
      async addSource(input) {
        const parsed = new URL(input.locator)
        expect(['http:', 'https:']).toContain(parsed.protocol)
        expect(parsed.username).toBe('')
        expect(parsed.password).toBe('')
        for (const key of parsed.searchParams.keys()) {
          expect(DEFAULT_LOCATOR_POLICY.sensitiveParams).not.toContain(key.toLowerCase())
        }
        const id = sourceIdOf({
          kind: input.kind,
          locator: parsed.href,
          contentHash: input.contentHash,
          excerpt: input.excerpt,
          section: input.section,
        })
        recordedInputs.push(input)
        return { id, retrievedAt: input.retrievedAt ?? 0, ...input } as SourceRecord
      },
    }
    const stored = await recordScienceEvidence(fakeEvidence, descriptors)
    expect(stored).toHaveLength(descriptors.length)
    expect(recordedInputs[2]).toEqual(toEvidenceSourceInput(ncbiSeq.evidence))
    await service.dispose()
  })

  it('enforces per-connector polite rate limiting, 429/503 retries, size caps, and disposal', async () => {
    let now = 10_000
    const sleeps: number[] = []
    let calls = 0
    const transport: ScienceTransport = {
      async send() {
        calls += 1
        if (calls === 1) return jsonResp({ error: 'slow down' }, 429, { 'retry-after': '1' })
        return jsonResp({
          struct: { title: 'CRAMBIN' },
          exptl: [{ method: 'X-RAY DIFFRACTION' }],
        })
      },
    }
    const spec = resolveScienceConfig({
      minIntervalMs: { 'rcsb-pdb': 150 },
      baseBackoffMs: 200,
      maxBackoffMs: 2000,
      maxRetries: 2,
      maxResponseBytes: 4096,
    })
    const service = new ScienceConnectorsServiceImpl({
      spec,
      transport,
      clock: { ...systemClock, now: () => new Date(now) },
      sleep: async (ms) => {
        sleeps.push(ms)
        now += ms
      },
    })

    const first = await service.pdbEntry({ pdbId: '1CRN' })
    expect(first.title).toBe('CRAMBIN')
    await service.pdbEntry({ pdbId: '1CRN' })
    // Retry-After 1s (1000ms) after first 429, plus polite spacing (150ms) between sequential calls.
    expect(sleeps).toContain(1000)
    expect(sleeps).toContain(150)

    await service.dispose()
    await expect(service.pdbEntry({ pdbId: '1CRN' })).rejects.toMatchObject({ code: 'PACK_SCIENCE_DISPOSED' })
  })

  it('rejects disabled connectors, 404, oversized bodies, excessive Retry-After, and non-GET transport calls', async () => {
    const spec = resolveScienceConfig({
      enabledConnectors: ['rcsb-pdb'],
      maxResponseBytes: 16,
      baseBackoffMs: 100,
      maxBackoffMs: 500,
      maxRetries: 1,
      minIntervalMs: { 'rcsb-pdb': 0 },
    })
    const oversized = new ScienceConnectorsServiceImpl({
      spec,
      transport: { async send() { return textResp('0123456789abcdef_overflow') } },
    })
    await expect(oversized.uniprotEntry({ accession: 'P69905' })).rejects.toMatchObject({ code: 'PACK_SCIENCE_CONNECTOR_DISABLED' })
    await expect(oversized.pdbEntry({ pdbId: '1CRN' })).rejects.toMatchObject({ code: 'PACK_SCIENCE_RESPONSE_TOO_LARGE' })

    const longRetry = new ScienceConnectorsServiceImpl({
      spec,
      transport: { async send() { return textResp('busy', 503, { 'retry-after': '120' }) } },
    })
    await expect(longRetry.pdbEntry({ pdbId: '1CRN' })).rejects.toMatchObject({ code: 'PACK_SCIENCE_RATE_LIMITED' })

    const notFound = new ScienceConnectorsServiceImpl({
      spec,
      transport: { async send() { return textResp('missing', 404) } },
    })
    await expect(notFound.pdbEntry({ pdbId: '1CRN' })).rejects.toMatchObject({ code: 'PACK_SCIENCE_NOT_FOUND' })

    const fetchTransport = createFetchScienceTransport(async () => new Response('ok'))
    await expect(fetchTransport.send({
      method: 'POST' as 'GET',
      url: 'https://example.org',
      headers: {},
      signal: new AbortController().signal,
      maxBytes: 100,
    })).rejects.toThrow(PackScienceError)
  })
})
