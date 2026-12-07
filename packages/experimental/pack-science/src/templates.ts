/**
 * Reusable scientific resident role and duty templates compatible with `@moonweaveai/cantilune-experimental-resident`.
 * Every template keeps lab instrument control out of scope and restricts scientific connectors to read-only access.
 * @module @moonweaveai/cantilune-experimental-pack-science/templates
 */

import { DutyId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ScienceDutyTemplate, ScienceRoleTemplate } from './types.ts'

const ROLE_TEMPLATES: readonly ScienceRoleTemplate[] = [
  {
    id: 'computational-biologist',
    role: { title: 'Computational Biologist' },
    summary: 'Retrieves and analyzes biological sequences, structures, single-cell matrices, and pathways via NCBI Entrez, UniProt, RCSB PDB, AlphaFold DB, Reactome, and Galaxy, recording SHA-256 evidence digests.',
    skills: [{ skill: 'bioinformatics-sequence-structure' }],
    connectors: ['ncbi-entrez', 'uniprot', 'rcsb-pdb', 'alphafold-db', 'reactome', 'galaxy'],
    verifiers: ['science-hash', 'data', 'executable'],
  },
  {
    id: 'cheminformatics-researcher',
    role: { title: 'Cheminformatics Researcher' },
    summary: 'Queries ChEMBL and Reactome read-only, computes descriptors and substructure filters with RDKit, and logs canonical SMILES SHA-256 hashes in the evidence ledger.',
    skills: [{ skill: 'cheminformatics-rdkit' }],
    connectors: ['chembl', 'reactome', 'rcsb-pdb'],
    verifiers: ['science-hash', 'data', 'executable'],
  },
  {
    id: 'formal-mathematics-verifier',
    role: { title: 'Formal Mathematics Verifier' },
    summary: 'Formalizes mathematical claims and scientific invariants in Lean 4 (with Mathlib cache), Z3 SMT-LIB 2, and SymPy, recording machine-checked verdicts through `ctx.verifiers`.',
    skills: [{ skill: 'formal-proof-lean-z3' }],
    connectors: [],
    verifiers: ['formal', 'executable'],
  },
  {
    id: 'scientific-literature-analyst',
    role: { title: 'Scientific Literature Analyst' },
    summary: 'Parses scholarly PDFs through MinerU, Docling, and GROBID docparse servers, cross-checks ClinicalTrials.gov and NCBI/Reactome records, and links extracted claims to hashed excerpts.',
    skills: [{ skill: 'scientific-literature-extraction' }],
    connectors: ['ncbi-entrez', 'clinicaltrials', 'reactome'],
    verifiers: ['science-hash', 'data'],
  },
]

/** Canonical scientific role templates shipped by the science pack. */
export const SCIENCE_ROLE_TEMPLATES: readonly ScienceRoleTemplate[] = Object.freeze(ROLE_TEMPLATES)

/** Canonical standing duty templates compatible with resident charters. */
export const SCIENCE_DUTY_TEMPLATES: readonly ScienceDutyTemplate[] = Object.freeze([
  Object.freeze({
    id: 'sequence-structure-steward',
    roleTemplateId: 'computational-biologist',
    duty: Object.freeze({
      id: DutyId('science-sequence-structure-steward'),
      kind: 'steward',
      triggers: Object.freeze([{ kind: 'schedule', config: { cron: '0 6 * * 1' } }]),
      procedure: Object.freeze({ skill: 'bioinformatics-sequence-structure' }),
      output: 'report-page',
      autonomy: 3,
      topicKey: Object.freeze({ template: 'science:sequence-structure:{{date}}' }),
      cooldownMs: 3_600_000,
      maxActivationsPerDay: 4,
    }),
  }),
  Object.freeze({
    id: 'compound-screen-patrol',
    roleTemplateId: 'cheminformatics-researcher',
    duty: Object.freeze({
      id: DutyId('science-compound-screen-patrol'),
      kind: 'patrol',
      triggers: Object.freeze([{ kind: 'schedule', config: { cron: '0 7 * * 1,4' } }]),
      procedure: Object.freeze({ skill: 'cheminformatics-rdkit' }),
      output: 'report-page',
      autonomy: 3,
      topicKey: Object.freeze({ template: 'science:chembl-screen:{{date}}' }),
      cooldownMs: 3_600_000,
      maxActivationsPerDay: 4,
    }),
  }),
  Object.freeze({
    id: 'formal-proof-verification',
    roleTemplateId: 'formal-mathematics-verifier',
    duty: Object.freeze({
      id: DutyId('science-formal-proof-verification'),
      kind: 'respond',
      triggers: Object.freeze([{ kind: 'space-event', config: { topic: 'formal-proof-request' } }]),
      procedure: Object.freeze({ skill: 'formal-proof-lean-z3' }),
      output: 'report-page',
      autonomy: 3,
      topicKey: Object.freeze({ template: 'science:formal:{{eventId}}' }),
      cooldownMs: 60_000,
      maxActivationsPerDay: 24,
    }),
  }),
  Object.freeze({
    id: 'literature-extraction-routine',
    roleTemplateId: 'scientific-literature-analyst',
    duty: Object.freeze({
      id: DutyId('science-literature-extraction-routine'),
      kind: 'routine',
      triggers: Object.freeze([{ kind: 'schedule', config: { cron: '0 8 * * 1-5' } }]),
      procedure: Object.freeze({ skill: 'scientific-literature-extraction' }),
      output: 'report-page',
      autonomy: 3,
      topicKey: Object.freeze({ template: 'science:literature:{{date}}' }),
      cooldownMs: 3_600_000,
      maxActivationsPerDay: 4,
    }),
  }),
])

/**
 * Return the pack's scientific role templates.
 * @returns immutable list of role templates.
 */
export function createScienceRoleTemplates(): readonly ScienceRoleTemplate[] {
  return SCIENCE_ROLE_TEMPLATES
}

/**
 * Return the pack's standing scientific duty templates.
 * @returns immutable list of duty templates.
 */
export function createScienceDutyTemplates(): readonly ScienceDutyTemplate[] {
  return SCIENCE_DUTY_TEMPLATES
}
