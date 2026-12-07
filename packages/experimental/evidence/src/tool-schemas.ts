/**
 * Parameter schemas of the evidence tools. Results are logged as the model-visible JSON text.
 * @module @moonweaveai/cantilune-experimental-evidence/tool-schemas
 */

import { CLAIM_KINDS, CLAIM_STATUSES, LINK_RELATIONS, SOURCE_KINDS } from './ids.ts'

const RUN_PROPERTIES = {
  commit: { type: 'string', description: 'Code commit the run executed, 40 or 64 lowercase hexadecimal digits.' },
  patchHash: { type: 'string', description: 'SHA-256 of uncommitted changes applied on top of the commit; optional.' },
  imageDigest: { type: 'string', description: 'Environment image digest, `sha256:` and 64 lowercase hexadecimal digits.' },
  lockfileHash: { type: 'string', description: 'SHA-256 of the dependency lockfile.' },
  seed: { type: 'string', description: 'Random seed, as text.' },
  command: { type: 'string', description: 'Command line that produced the metrics. Credential-like values are replaced with [REDACTED]; pass secrets through the environment instead, because a redacted command cannot be rerun.' },
  datasetHash: { type: 'string', description: 'SHA-256 of the input dataset.' },
  metricsHash: { type: 'string', description: 'SHA-256 of the metrics artifact.' },
  startedAt: { type: 'integer', description: 'Epoch milliseconds when the run started.' },
  endedAt: { type: 'integer', description: 'Epoch milliseconds when the run ended.' },
} as const

const SOURCE_PROPERTIES = {
  kind: { type: 'string', required: true, enum: SOURCE_KINDS, description: 'What the source is.' },
  locator: {
    type: 'string',
    description: 'URL, DOI, arXiv id, file path (relative to the working directory or inside the environment), dataset reference, or Session event reference. For experiment-run, the id of a recorded run; omit it when `run` creates one.',
  },
  excerpt: { type: 'string', description: 'The passage that supports or contradicts the claim, copied verbatim. evidence_verify later checks that it is still present.' },
  page: { type: 'integer', description: 'One-based page of the passage.' },
  section: { type: 'string', description: 'Section of the passage.' },
  figure: { type: 'string', description: 'Figure or table label of the passage.' },
  contentHash: { type: 'string', description: 'SHA-256 of the cited content as 64 lowercase hexadecimal digits. Omit it to hash the excerpt.' },
  run: {
    type: 'object',
    additionalProperties: false,
    description: 'Reproducibility tuple of an experiment-run source: creates the run, or fills fields that the run named by `locator` does not hold yet. A result claim needs every field except patchHash.',
    properties: RUN_PROPERTIES,
  },
} as const

/** Parameters of `evidence_add`. */
export const ADD_PARAMETERS = {
  text: { type: 'string', required: true, description: 'The claim as one self-contained statement.' },
  kind: {
    type: 'string',
    required: true,
    enum: CLAIM_KINDS,
    description: 'fact, number, citation, result (a measured outcome; it needs a supporting experiment-run source with a complete run), or hypothesis.',
  },
  confidence: { type: 'number', required: true, description: 'Your confidence from 0 to 1.' },
  sources: {
    type: 'array',
    description: 'Sources to cite now; more can be linked later with evidence_link.',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...SOURCE_PROPERTIES,
        relation: { type: 'string', enum: LINK_RELATIONS, description: 'supports (default) or contradicts.' },
      },
    },
  },
} as const

/** Parameters of `evidence_link`. */
export const LINK_PARAMETERS = {
  claimId: { type: 'string', required: true, description: 'Id of the claim to extend.' },
  sourceId: { type: 'string', description: 'Id of a stored source. Give this or `source`, not both.' },
  source: {
    type: 'object',
    additionalProperties: false,
    description: 'A new source to record and link. Give this or `sourceId`, not both.',
    properties: SOURCE_PROPERTIES,
  },
  relation: { type: 'string', enum: LINK_RELATIONS, description: 'supports (default) or contradicts.' },
} as const

/** Parameters of `evidence_verify`. */
export const VERIFY_PARAMETERS = {
  claimId: { type: 'string', required: true, description: 'Id of the claim.' },
  sourceIds: {
    type: 'array',
    description: 'Optional subset of linked source ids to check in this batch (at most maxToolSources). Omit to check every linked source.',
    items: { type: 'string' },
  },
  retract: { type: 'boolean', description: 'Withdraw the claim instead of verifying it. The claim and its sources stay recorded with status retracted.' },
  reason: { type: 'string', description: 'Why the claim is withdrawn; required with retract.' },
} as const

/** Parameters of `evidence_query`. */
export const QUERY_PARAMETERS = {
  claimId: { type: 'string', description: 'Id of one claim; returns it with its sources, runs, and status history.' },
  text: { type: 'string', description: 'Keep claims whose text contains this, ignoring case.' },
  kind: { type: 'string', enum: CLAIM_KINDS, description: 'Keep claims of this kind.' },
  status: { type: 'string', enum: CLAIM_STATUSES, description: 'Keep claims with this status.' },
  mine: { type: 'boolean', description: 'Keep only claims recorded in this Session.' },
  limit: { type: 'integer', description: 'Most claims to list.' },
} as const

const ACTOR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: true,
  properties: {
    kind: { type: 'string', required: true, enum: ['human', 'resident', 'session', 'system'] },
    id: { type: 'string', required: true },
  },
} as const

const SOURCE_VIEW = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: SOURCE_KINDS },
    locator: { type: 'string', required: true },
    relation: { type: 'string', required: true, enum: LINK_RELATIONS },
    excerpt: { type: 'string' },
    page: { type: 'integer' },
    section: { type: 'string' },
    figure: { type: 'string' },
    linkedBy: ACTOR_SCHEMA,
  },
} as const

/** Result of `evidence_add`. */
export const ADD_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    claimId: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: CLAIM_KINDS },
    status: { type: 'string', required: true, enum: CLAIM_STATUSES },
    alreadyRecorded: { type: 'boolean', required: true, description: 'True when the claim text and kind were already in the ledger; only the new links were added.' },
    sources: { type: 'array', required: true, items: SOURCE_VIEW },
  },
} as const

/** Result of `evidence_link`. */
export const LINK_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    claimId: { type: 'string', required: true },
    sourceId: { type: 'string', required: true },
    relation: { type: 'string', required: true, enum: LINK_RELATIONS },
    linkedBy: ACTOR_SCHEMA,
  },
} as const

const CHECK_VIEW = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sourceId: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: SOURCE_KINDS },
    locator: { type: 'string', required: true },
    relation: { type: 'string', required: true, enum: LINK_RELATIONS },
    method: { type: 'string', required: true, enum: ['refetch', 'rerun', 'none'] },
    outcome: { type: 'string', required: true, enum: ['confirmed', 'changed', 'contradicted', 'unchecked'] },
    detail: { type: 'string', required: true },
  },
} as const

/** Result of `evidence_verify`. */
export const VERIFY_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    claimId: { type: 'string', required: true },
    action: { type: 'string', required: true, enum: ['verify', 'retract'] },
    previousStatus: { type: 'string', required: true, enum: CLAIM_STATUSES },
    status: { type: 'string', required: true, enum: CLAIM_STATUSES },
    recorded: { type: 'boolean', required: true, description: 'Whether the status change was recorded; false when no source could be checked or the claim was already retracted.' },
    checks: { type: 'array', required: true, items: CHECK_VIEW },
  },
} as const

const CLAIM_SUMMARY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: CLAIM_KINDS },
    status: { type: 'string', required: true, enum: CLAIM_STATUSES },
    confidence: { type: 'number', required: true },
    verifier: { type: 'string' },
    text: { type: 'string', required: true },
  },
} as const

const RUN_VIEW = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    commit: { type: 'string' },
    patchHash: { type: 'string' },
    imageDigest: { type: 'string' },
    lockfileHash: { type: 'string' },
    seed: { type: 'string' },
    command: { type: 'string' },
    datasetHash: { type: 'string' },
    metricsHash: { type: 'string' },
    startedAt: { type: 'integer' },
    endedAt: { type: 'integer' },
  },
} as const

const HISTORY_VIEW = {
  type: 'object',
  additionalProperties: false,
  properties: {
    index: { type: 'integer', required: true },
    status: { type: 'string', required: true, enum: CLAIM_STATUSES },
    previousStatus: { type: 'string', enum: CLAIM_STATUSES },
    verifier: { type: 'string' },
    by: ACTOR_SCHEMA,
    note: { type: 'string' },
  },
} as const

/** Result of `evidence_query`. */
export const QUERY_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    total: { type: 'integer', required: true, description: 'Claims that match before the limit.' },
    claims: { type: 'array', required: true, items: CLAIM_SUMMARY, description: 'Matching claims in creation order, with text shortened; query one claimId for the full text.' },
    detail: {
      type: 'object',
      additionalProperties: false,
      description: 'Present when claimId was given.',
      properties: {
        claim: { ...CLAIM_SUMMARY, required: true },
        createdBy: ACTOR_SCHEMA,
        sources: { type: 'array', required: true, items: SOURCE_VIEW },
        runs: { type: 'array', required: true, items: RUN_VIEW },
        history: { type: 'array', required: true, items: HISTORY_VIEW },
      },
    },
  },
} as const
