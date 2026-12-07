/**
 * `data` verifier: checks a tabular dataset against a column schema with units, and against lookahead and
 * survivorship bias rules.
 * @module @moonweaveai/cantilune-experimental-verify/builtins/data
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { z } from 'zod'
import type { Verdict, Verifier, VerifierRuntime } from '../types.ts'
import { FindingCollector, deterministicVerdict, relativePath } from './common.ts'
import { VerifyError } from '../errors.ts'

/** Timestamp as epoch milliseconds or an ISO 8601 string. */
const timestamp = z.union([z.number(), z.string().min(1)])
const cell = z.union([z.string(), z.number(), z.boolean(), z.null()])

const columnSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['number', 'integer', 'string', 'boolean', 'timestamp']),
  required: z.boolean().default(true),
  /** Smallest accepted value of a `number` or `integer` column. */
  min: z.number().optional(),
  /** Largest accepted value of a `number` or `integer` column. */
  max: z.number().optional(),
  /** Column that names each row's unit, and the unit this column must be expressed in. */
  unit: z.object({ column: z.string().min(1), expected: z.string().min(1) }).strict().optional(),
}).strict()

/** Artifact of the `data` verifier. */
export const dataSchema = z.object({
  /** Rows to check: given inline, or read from a JSON array or JSON Lines file in the environment. */
  data: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('inline'), rows: z.array(z.record(z.string(), cell)) }).strict(),
    z.object({ kind: z.literal('file'), path: relativePath, format: z.enum(['json', 'jsonl']) }).strict(),
  ]),
  /** Declared columns. */
  columns: z.array(columnSchema).min(1),
  /** Whether a column absent from `columns` is a finding. */
  strictColumns: z.boolean().default(true),
  /** Lookahead check: a value must be available no later than the decision made from it. */
  lookahead: z.object({ decisionColumn: z.string().min(1), availableColumn: z.string().min(1) }).strict().optional(),
  /** Survivorship check: entities that left the universe during the period must still be in the data. */
  survivorship: z.object({
    entityColumn: z.string().min(1),
    periodStart: timestamp,
    periodEnd: timestamp,
    universe: z.array(z.object({ id: z.string().min(1), delistedAt: timestamp.optional() }).strict()).min(1),
  }).strict().optional(),
}).strict()

/** Validated artifact of the `data` verifier. */
export type DataArtifact = z.infer<typeof dataSchema>

type Row = Readonly<Record<string, string | number | boolean | null>>
type Column = DataArtifact['columns'][number]

function toMillis(value: unknown): number | undefined {
  if (typeof value === 'number') return value
  if (typeof value !== 'string') return undefined
  const millis = Date.parse(value)
  return Number.isNaN(millis) ? undefined : millis
}

function parseRows(text: string, format: 'json' | 'jsonl', label: string): unknown {
  try {
    switch (format) {
      case 'json':
        return JSON.parse(text)
      case 'jsonl':
        return text.split(/\r?\n/).filter(line => line.trim() !== '').map((line): unknown => JSON.parse(line))
      /* v8 ignore next 3 -- the format union is closed and every member is handled above. */
      default:
        return assertNever(format)
    }
  } catch (cause) {
    throw new VerifyError(`dataset "${label}" is not valid ${format}`, 'VERIFY_ARTIFACT_INVALID', { cause })
  }
}

interface LoadedRows {
  readonly label: string
  readonly content: string
  readonly rows: readonly Row[]
}

async function loadRows(artifact: DataArtifact, runtime: VerifierRuntime): Promise<LoadedRows> {
  const { data } = artifact
  if (data.kind === 'inline') return { label: 'data/inline', content: JSON.stringify(data.rows), rows: data.rows }
  const text = await runtime.files.readText(data.path, runtime.options.cwd, runtime.signal)
  const parsed = z.array(z.record(z.string(), cell)).safeParse(parseRows(text, data.format, data.path))
  if (!parsed.success) throw new VerifyError(`dataset "${data.path}" must hold an array of flat records`, 'VERIFY_ARTIFACT_INVALID')
  return { label: data.path, content: text, rows: parsed.data }
}

function typeFits(column: Column, value: string | number | boolean): boolean {
  switch (column.type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'string':
      return typeof value === 'string'
    case 'boolean':
      return typeof value === 'boolean'
    case 'timestamp':
      return toMillis(value) !== undefined
    /* v8 ignore next 3 -- the column type union is closed and every member is handled above. */
    default:
      return assertNever(column.type)
  }
}

function checkColumns(artifact: DataArtifact, rows: readonly Row[], findings: FindingCollector): void {
  const declared = new Set(artifact.columns.map(column => column.name))
  if (artifact.strictColumns) {
    const unitColumns = new Set(artifact.columns.flatMap(column => column.unit === undefined ? [] : [column.unit.column]))
    const undeclared = new Set(rows.flatMap(row => Object.keys(row)).filter(name => !declared.has(name) && !unitColumns.has(name)))
    for (const name of undeclared) findings.add({ code: 'UNDECLARED_COLUMN', message: `column "${name}" is not declared`, location: `column "${name}"` })
  }
  rows.forEach((row, index) => {
    for (const column of artifact.columns) {
      const location = `row ${index + 1}, column "${column.name}"`
      const value = row[column.name]
      if (value === undefined || value === null) {
        if (column.required) findings.add({ code: 'MISSING_VALUE', message: 'a required value is missing', location })
        continue
      }
      if (!typeFits(column, value)) {
        findings.add({ code: 'WRONG_TYPE', message: `the value is not a ${column.type}`, location })
        continue
      }
      if (typeof value === 'number' && column.type !== 'timestamp') {
        if (column.min !== undefined && value < column.min) findings.add({ code: 'BELOW_MIN', message: `the value is below ${column.min}`, location })
        if (column.max !== undefined && value > column.max) findings.add({ code: 'ABOVE_MAX', message: `the value is above ${column.max}`, location })
      }
      if (column.unit !== undefined && row[column.unit.column] !== column.unit.expected) {
        findings.add({ code: 'UNIT_MISMATCH', message: `the unit must be ${column.unit.expected}`, location })
      }
    }
  })
}

function checkLookahead(check: NonNullable<DataArtifact['lookahead']>, rows: readonly Row[], findings: FindingCollector): void {
  rows.forEach((row, index) => {
    const decision = toMillis(row[check.decisionColumn])
    const available = toMillis(row[check.availableColumn])
    const location = `row ${index + 1}`
    if (decision === undefined || available === undefined) {
      findings.add({ code: 'LOOKAHEAD_UNCHECKABLE', message: `"${check.decisionColumn}" and "${check.availableColumn}" must both be timestamps`, location })
    } else if (available > decision) {
      findings.add({ code: 'LOOKAHEAD', message: 'the value became available after the decision made from it', location })
    }
  })
}

function checkSurvivorship(check: NonNullable<DataArtifact['survivorship']>, rows: readonly Row[], findings: FindingCollector): void {
  const start = toMillis(check.periodStart)
  const end = toMillis(check.periodEnd)
  if (start === undefined || end === undefined) {
    findings.add({ code: 'SURVIVORSHIP_UNCHECKABLE', message: 'periodStart and periodEnd must be timestamps' })
    return
  }
  const present = new Set(rows.map(row => row[check.entityColumn]))
  for (const entity of check.universe) {
    const delisted = toMillis(entity.delistedAt)
    if (delisted !== undefined && delisted >= start && delisted <= end && !present.has(entity.id)) {
      findings.add({ code: 'SURVIVORSHIP', message: `"${entity.id}" left the universe during the period but is absent from the data`, location: `entity "${entity.id}"` })
    }
  }
}

/** The `data` verifier. */
export const dataVerifier: Verifier<DataArtifact> = {
  schema: dataSchema,
  async run(artifact, runtime): Promise<Verdict> {
    const loaded = await loadRows(artifact, runtime)
    const subject = { label: loaded.label, content: loaded.content }
    const findings = new FindingCollector(runtime.settings.maxFindings)
    if (loaded.rows.length > runtime.settings.maxDataRows) {
      return {
        status: 'unverified',
        confidence: 1,
        findings: [{ code: 'TOO_MANY_ROWS', message: `the dataset has ${loaded.rows.length} rows; at most ${runtime.settings.maxDataRows} are checked` }],
        subject,
      }
    }
    if (loaded.rows.length === 0) findings.add({ code: 'EMPTY_DATASET', message: 'the dataset has no rows' })
    checkColumns(artifact, loaded.rows, findings)
    if (artifact.lookahead !== undefined) checkLookahead(artifact.lookahead, loaded.rows, findings)
    if (artifact.survivorship !== undefined) checkSurvivorship(artifact.survivorship, loaded.rows, findings)
    return deterministicVerdict(findings, subject)
  },
}
