/**
 * Deterministic LaTeX macro and table fragment generator backed by verified `ctx.evidence` claims.
 * Emits `generated/*.tex` files tagging each macro with its `ClaimId` and `RunId`, and refuses
 * missing, unverified, contradicted, or retracted claims cleanly.
 * @module @moonweaveai/cantilune-experimental-research-loop/manuscript/macros
 */

import { RunId, type ClaimId, type EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import { ResearchLoopError } from '../errors.ts'
import type { CampaignId } from '../ids.ts'

const LATEX_MACRO_NAME = /^[A-Za-z]+$/u
const TABLE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const LITERAL_NUMBER = /(?<![A-Za-z_\d.])\d+(?:[.,]\d+)*(?![A-Za-z_])/u
const FORBIDDEN_TEX_PRIMITIVE = /\\(?:write18|immediate|openout|input|include|catcode)\b/u

/** Environment text file writer/reader seam used by manuscript generation and compilation. */
export interface ManuscriptFilePort {
  /**
   * Read a UTF-8 text file relative to `cwd` inside the environment.
   * @param relativePath - workspace-relative file path.
   * @param cwd - working directory inside the environment.
   * @param signal - stops the read when aborted.
   * @returns decoded UTF-8 file text.
   */
  readText(relativePath: string, cwd: string, signal?: AbortSignal): Promise<string>
  /**
   * Write a UTF-8 text file relative to `cwd` inside the environment, creating parent directories as needed.
   * @param relativePath - workspace-relative destination path.
   * @param content - UTF-8 file contents.
   * @param cwd - working directory inside the environment.
   * @param signal - stops the write when aborted.
   */
  writeText(relativePath: string, content: string, cwd: string, signal?: AbortSignal): Promise<void>
}

/** One verified claim binding to emit as a deterministic LaTeX macro (`\newcommand{\<macroName>}{<value>}`). */
export interface ManuscriptMacroSpec {
  /** LaTeX command name without the leading backslash (ASCII letters only, for example `claimTopTwoAcc`). */
  readonly macroName: string
  /** Evidence claim id backing this macro; must exist and hold status `'supported'`. */
  readonly claimId: ClaimId
  /** Typeset value inserted into the macro definition (for example `89.4\%` or `0.894`). */
  readonly value: string
  /** Optional explicit experiment run id; defaults to the claim's supporting `experiment-run` source when present. */
  readonly runId?: RunId | undefined
  /** Optional short comment describing the metric or unit. */
  readonly description?: string | undefined
}

/** One cell in a generated LaTeX table fragment. */
export interface ManuscriptTableCell {
  /** Macro name from the generated macro set (without leading backslash), emitted as `\<macroName>`. */
  readonly macroName?: string | undefined
  /** Non-numeric text label emitted when `macroName` is absent; numeric literals are refused. */
  readonly text?: string | undefined
  /** Optional emphasis wrapper applied to the cell contents. */
  readonly emphasis?: 'plain' | 'bold' | 'italic' | undefined
}

/** One body row in a generated LaTeX table fragment. */
export interface ManuscriptTableRow {
  /** Row label placed in the first column. */
  readonly label: string
  /** Data cells for the remaining columns. */
  readonly cells: readonly ManuscriptTableCell[]
}

/** Specification of one generated `generated/table-<id>.tex` fragment. */
export interface ManuscriptTableSpec {
  /** Kebab-case table identifier producing `<outputDir>/table-<id>.tex`. */
  readonly id: string
  /** Table caption text (reference macros instead of unlinked literal numbers). */
  readonly caption: string
  /** LaTeX `\label{...}` key. */
  readonly label: string
  /** Column header titles, including the first row-label column. */
  readonly columns: readonly string[]
  /** Optional LaTeX tabular column alignment string (for example `lcc`); defaults to `l` followed by `r` columns. */
  readonly alignment?: string | undefined
  /** Table body rows referencing verified macros. */
  readonly rows: readonly ManuscriptTableRow[]
}

/** Input to {@link generateManuscriptMacros}. */
export interface GenerateManuscriptMacrosInput {
  /** Optional owning campaign id; verified to exist when called through `ctx.researchLoop`. */
  readonly campaignId?: CampaignId | undefined
  /** Verified claim bindings emitted into `<outputDir>/<macrosFileName>`. */
  readonly macros: readonly ManuscriptMacroSpec[]
  /** Optional table fragments emitted into `<outputDir>/table-<id>.tex`. */
  readonly tables?: readonly ManuscriptTableSpec[] | undefined
  /** Workspace-relative output directory; defaults to configured `manuscriptGeneratedDir` (`'generated'`). */
  readonly outputDir?: string | undefined
  /** Filename for the macro definitions inside `outputDir`; defaults to `'macros.tex'`. */
  readonly macrosFileName?: string | undefined
  /** Environment working directory required when `writeFiles` is `true`. */
  readonly cwd?: string | undefined
  /** When `true`, writes every generated `.tex` file through the configured environment file port. */
  readonly writeFiles?: boolean | undefined
  /** Cancels environment writes when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** One verified macro emitted into `generated/macros.tex`. */
export interface GeneratedMacroEntry {
  /** LaTeX macro name without leading backslash. */
  readonly macroName: string
  /** Evidence claim id backing this macro. */
  readonly claimId: ClaimId
  /** Experiment run id linked to this claim, when backed by an experiment run. */
  readonly runId?: RunId | undefined
  /** Typeset value emitted inside `\newcommand`. */
  readonly value: string
  /** Verifier name recorded on the evidence claim, when present. */
  readonly verifier?: string | undefined
}

/** One generated `.tex` file produced from verified evidence claims. */
export interface GeneratedTexFile {
  /** Workspace-relative path (for example `generated/macros.tex` or `generated/table-main-results.tex`). */
  readonly relativePath: string
  /** Deterministic UTF-8 LaTeX file content ending with a single trailing newline. */
  readonly content: string
  /** Whether this file holds macro definitions or a table fragment. */
  readonly kind: 'macros' | 'table'
  /** Claim ids referenced by this generated file, sorted deterministically. */
  readonly claimIds: readonly ClaimId[]
  /** Run ids referenced by this generated file, sorted deterministically. */
  readonly runIds: readonly RunId[]
}

/** Output of {@link generateManuscriptMacros}. */
export interface GenerateManuscriptMacrosResult {
  /** Generated `.tex` files (`macros.tex` first, followed by table fragments sorted by id). */
  readonly files: readonly GeneratedTexFile[]
  /** Verified macro entries sorted deterministically by `macroName`. */
  readonly entries: readonly GeneratedMacroEntry[]
  /** Macro name (without backslash) to `ClaimId` map compatible with `latex-claim-consistency`. */
  readonly claimsMap: Readonly<Record<string, ClaimId>>
  /** Workspace-relative paths written when `writeFiles` was `true`. */
  readonly writtenPaths: readonly string[]
}

function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function assertCleanRelativePath(value: string, field: string): string {
  const trimmed = value.trim()
  const segments = trimmed.split('/')
  if (
    trimmed.length === 0
    || trimmed.startsWith('/')
    || trimmed.includes('\\')
    || trimmed.includes('\0')
    || segments.some(segment => segment === '' || segment === '.' || segment === '..')
  ) {
    throw new ResearchLoopError(`${field} must be a clean workspace-relative path`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  return trimmed
}

function assertCleanTexValue(value: string, field: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new ResearchLoopError(`${field} must be non-empty`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  if (/[\r\n\0]/u.test(trimmed)) {
    throw new ResearchLoopError(`${field} must be single-line text`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  if (FORBIDDEN_TEX_PRIMITIVE.test(trimmed)) {
    throw new ResearchLoopError(`${field} contains a disallowed TeX primitive`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  let depth = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth < 0) {
        throw new ResearchLoopError(`${field} contains unbalanced braces`, 'RESEARCH_LOOP_INPUT_INVALID')
      }
    }
  }
  if (depth !== 0) {
    throw new ResearchLoopError(`${field} contains unbalanced braces`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  return trimmed
}

function resolveRunIdForClaim(
  evidence: EvidenceService,
  claimId: ClaimId,
  explicitRunId?: RunId,
): RunId | undefined {
  const linkedRunIds: RunId[] = []
  for (const link of evidence.linksOf(claimId)) {
    if (link.relation !== 'supports') continue
    const source = evidence.getSource(link.sourceId)
    if (source?.kind === 'experiment-run') {
      linkedRunIds.push(RunId(source.locator))
    }
  }
  if (explicitRunId !== undefined) {
    const storedRun = evidence.getRun(explicitRunId)
    if (storedRun === undefined) {
      throw new ResearchLoopError(
        `macro claim "${claimId}" references unknown experiment run "${explicitRunId}"`,
        'RESEARCH_LOOP_INPUT_INVALID',
        { claimId },
      )
    }
    if (linkedRunIds.length > 0 && !linkedRunIds.includes(explicitRunId)) {
      throw new ResearchLoopError(
        `macro run "${explicitRunId}" does not match supporting experiment runs for claim "${claimId}"`,
        'RESEARCH_LOOP_INPUT_INVALID',
        { claimId },
      )
    }
    return explicitRunId
  }
  return linkedRunIds[0]
}

function formatTableCell(
  cell: ManuscriptTableCell,
  entryByName: ReadonlyMap<string, GeneratedMacroEntry>,
  tableId: string,
  referencedClaims: Set<ClaimId>,
  referencedRuns: Set<RunId>,
): string {
  const hasMacro = cell.macroName !== undefined
  const hasText = cell.text !== undefined
  if (hasMacro === hasText) {
    throw new ResearchLoopError(
      `table "${tableId}" cell must specify exactly one of macroName or text`,
      'RESEARCH_LOOP_INPUT_INVALID',
    )
  }
  let inner: string
  if (cell.macroName !== undefined) {
    const entry = entryByName.get(cell.macroName)
    if (entry === undefined) {
      throw new ResearchLoopError(
        `table "${tableId}" references undefined macro "${cell.macroName}"`,
        'RESEARCH_LOOP_INPUT_INVALID',
      )
    }
    referencedClaims.add(entry.claimId)
    if (entry.runId !== undefined) referencedRuns.add(entry.runId)
    inner = `\\${entry.macroName}`
  } else if (cell.text !== undefined) {
    const text = assertCleanTexValue(cell.text, `table "${tableId}" cell text`)
    if (LITERAL_NUMBER.test(text)) {
      throw new ResearchLoopError(
        `table "${tableId}" cell text "${text}" contains a literal number; emit it via a verified claim macro instead`,
        'RESEARCH_LOOP_INPUT_INVALID',
      )
    }
    inner = text
  } else {
    throw new ResearchLoopError(
      `table "${tableId}" cell must specify exactly one of macroName or text`,
      'RESEARCH_LOOP_INPUT_INVALID',
    )
  }
  if (cell.emphasis === 'bold') return `\\textbf{${inner}}`
  if (cell.emphasis === 'italic') return `\\textit{${inner}}`
  return inner
}

function renderMacrosFile(entries: readonly GeneratedMacroEntry[], descriptions: ReadonlyMap<string, string>): string {
  const lines: string[] = [
    '% Generated by @moonweaveai/cantilune-experimental-research-loop from verified evidence claims. Do not edit by hand.',
  ]
  for (const entry of entries) {
    const runTag = entry.runId ?? 'none'
    const verifierTag = entry.verifier ?? 'unspecified'
    const desc = descriptions.get(entry.macroName)
    const suffix = desc === undefined ? '' : ` note=${desc}`
    lines.push(`% claim=${entry.claimId} run=${runTag} verifier=${verifierTag}${suffix}`)
    lines.push(`\\newcommand{\\${entry.macroName}}{${entry.value}}`)
  }
  return `${lines.join('\n')}\n`
}

function renderTableFile(
  table: ManuscriptTableSpec,
  entryByName: ReadonlyMap<string, GeneratedMacroEntry>,
  outputDir: string,
): GeneratedTexFile {
  const id = table.id.trim()
  if (!TABLE_ID.test(id)) {
    throw new ResearchLoopError(
      `table id "${table.id}" must be lowercase kebab-case`,
      'RESEARCH_LOOP_INPUT_INVALID',
    )
  }
  if (table.columns.length < 2) {
    throw new ResearchLoopError(
      `table "${id}" must define at least 2 columns`,
      'RESEARCH_LOOP_INPUT_INVALID',
    )
  }
  if (table.rows.length === 0) {
    throw new ResearchLoopError(
      `table "${id}" must define at least 1 row`,
      'RESEARCH_LOOP_INPUT_INVALID',
    )
  }
  const caption = assertCleanTexValue(table.caption, `table "${id}" caption`)
  const label = assertCleanTexValue(table.label, `table "${id}" label`)
  const columns = table.columns.map((col, idx) => assertCleanTexValue(col, `table "${id}" columns[${idx}]`))
  const alignment = table.alignment === undefined
    ? `l${'r'.repeat(columns.length - 1)}`
    : assertCleanTexValue(table.alignment, `table "${id}" alignment`)

  const referencedClaims = new Set<ClaimId>()
  const referencedRuns = new Set<RunId>()
  const renderedRows: string[] = []

  for (const [rowIndex, row] of table.rows.entries()) {
    const rowLabel = assertCleanTexValue(row.label, `table "${id}" rows[${rowIndex}].label`)
    if (row.cells.length !== columns.length - 1) {
      throw new ResearchLoopError(
        `table "${id}" row "${rowLabel}" has ${row.cells.length} cell(s), expected ${columns.length - 1}`,
        'RESEARCH_LOOP_INPUT_INVALID',
      )
    }
    const formattedCells = row.cells.map(cell =>
      formatTableCell(cell, entryByName, id, referencedClaims, referencedRuns),
    )
    renderedRows.push(`    ${[rowLabel, ...formattedCells].join(' & ')} \\\\`)
  }

  const claimIds = [...referencedClaims].sort(compareCodePoints)
  const runIds = [...referencedRuns].sort(compareCodePoints)
  const lines = [
    '% Generated by @moonweaveai/cantilune-experimental-research-loop from verified evidence claims. Do not edit by hand.',
    `% claims=${claimIds.length > 0 ? claimIds.join(',') : 'none'} runs=${runIds.length > 0 ? runIds.join(',') : 'none'}`,
    '\\begin{table}[t]',
    '  \\centering',
    `  \\caption{${caption}}`,
    `  \\label{${label}}`,
    `  \\begin{tabular}{${alignment}}`,
    '    \\toprule',
    `    ${columns.join(' & ')} \\\\`,
    '    \\midrule',
    ...renderedRows,
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
  ]

  return {
    relativePath: `${outputDir}/table-${id}.tex`,
    content: `${lines.join('\n')}\n`,
    kind: 'table',
    claimIds,
    runIds,
  }
}

/**
 * Emit deterministic `generated/*.tex` macro definitions and table fragments directly from verified claims
 * in `ctx.evidence`, refusing missing, unverified, contradicted, or retracted claims.
 * @param evidence - mounted evidence claim ledger backing every emitted macro.
 * @param input - macro bindings, optional table specifications, output directory, and optional file writing.
 * @param options - default output directory and optional environment file port for writing files.
 * @returns generated `.tex` files, verified macro entries, `claimsMap` for `latex-claim-consistency`, and written paths.
 * @throws ResearchLoopError `RESEARCH_LOOP_CLAIM_RETRACTED` for retracted claims, `RESEARCH_LOOP_CLAIM_UNVERIFIED`
 *   for missing/unverified/contradicted claims, or `RESEARCH_LOOP_INPUT_INVALID` for invalid macro/table inputs.
 */
export async function generateManuscriptMacros(
  evidence: EvidenceService,
  input: GenerateManuscriptMacrosInput,
  options: {
    readonly defaultOutputDir: string
    readonly files?: ManuscriptFilePort | undefined
  },
): Promise<GenerateManuscriptMacrosResult> {
  if (input.macros.length === 0) {
    throw new ResearchLoopError('generateManuscriptMacros requires at least one macro binding', 'RESEARCH_LOOP_INPUT_INVALID')
  }
  const outputDir = assertCleanRelativePath(input.outputDir ?? options.defaultOutputDir, 'outputDir')
  const macrosFileName = assertCleanRelativePath(input.macrosFileName ?? 'macros.tex', 'macrosFileName')
  if (macrosFileName.includes('/')) {
    throw new ResearchLoopError('macrosFileName must be a single filename without directory separators', 'RESEARCH_LOOP_INPUT_INVALID')
  }

  const seenMacroNames = new Set<string>()
  const descriptions = new Map<string, string>()
  const unsortedEntries: GeneratedMacroEntry[] = []

  for (const spec of input.macros) {
    const macroName = spec.macroName.trim()
    if (!LATEX_MACRO_NAME.test(macroName)) {
      throw new ResearchLoopError(
        `macroName "${spec.macroName}" must contain only ASCII letters [A-Za-z] with no leading backslash`,
        'RESEARCH_LOOP_INPUT_INVALID',
        { claimId: spec.claimId },
      )
    }
    if (seenMacroNames.has(macroName)) {
      throw new ResearchLoopError(
        `duplicate macroName "${macroName}"`,
        'RESEARCH_LOOP_INPUT_INVALID',
        { claimId: spec.claimId },
      )
    }
    seenMacroNames.add(macroName)

    const value = assertCleanTexValue(spec.value, `macro "${macroName}" value`)
    const claim = evidence.getClaim(spec.claimId)
    if (claim === undefined) {
      throw new ResearchLoopError(
        `cannot emit macro \\${macroName}: claim "${spec.claimId}" does not exist in the evidence ledger`,
        'RESEARCH_LOOP_CLAIM_UNVERIFIED',
        { claimId: spec.claimId },
      )
    }
    if (claim.status === 'retracted') {
      throw new ResearchLoopError(
        `cannot emit macro \\${macroName}: claim "${spec.claimId}" is retracted`,
        'RESEARCH_LOOP_CLAIM_RETRACTED',
        { claimId: spec.claimId },
      )
    }
    if (claim.status !== 'supported') {
      throw new ResearchLoopError(
        `cannot emit macro \\${macroName}: claim "${spec.claimId}" has status "${claim.status}" instead of "supported"`,
        'RESEARCH_LOOP_CLAIM_UNVERIFIED',
        { claimId: spec.claimId },
      )
    }

    const runId = resolveRunIdForClaim(evidence, claim.id, spec.runId)
    if (spec.description !== undefined) {
      descriptions.set(macroName, assertCleanTexValue(spec.description, `macro "${macroName}" description`))
    }
    unsortedEntries.push({
      macroName,
      claimId: claim.id,
      ...runId === undefined ? {} : { runId },
      value,
      ...claim.verifier === undefined ? {} : { verifier: claim.verifier },
    })
  }

  const entries = unsortedEntries.sort((a, b) => compareCodePoints(a.macroName, b.macroName))
  const entryByName = new Map(entries.map(entry => [entry.macroName, entry]))
  const claimsMap: Record<string, ClaimId> = {}
  const allClaimIds = new Set<ClaimId>()
  const allRunIds = new Set<RunId>()
  for (const entry of entries) {
    claimsMap[entry.macroName] = entry.claimId
    allClaimIds.add(entry.claimId)
    if (entry.runId !== undefined) allRunIds.add(entry.runId)
  }

  const macrosFile: GeneratedTexFile = {
    relativePath: `${outputDir}/${macrosFileName}`,
    content: renderMacrosFile(entries, descriptions),
    kind: 'macros',
    claimIds: [...allClaimIds].sort(compareCodePoints),
    runIds: [...allRunIds].sort(compareCodePoints),
  }

  const seenTableIds = new Set<string>()
  const tableFiles: GeneratedTexFile[] = []
  const sortedTables = [...(input.tables ?? [])].sort((a, b) => compareCodePoints(a.id.trim(), b.id.trim()))
  for (const table of sortedTables) {
    const id = table.id.trim()
    if (seenTableIds.has(id)) {
      throw new ResearchLoopError(`duplicate table id "${id}"`, 'RESEARCH_LOOP_INPUT_INVALID')
    }
    seenTableIds.add(id)
    tableFiles.push(renderTableFile(table, entryByName, outputDir))
  }

  const files: readonly GeneratedTexFile[] = [macrosFile, ...tableFiles]
  const writtenPaths: string[] = []
  if (input.writeFiles === true) {
    if (options.files === undefined) {
      throw new ResearchLoopError(
        'writeFiles requires ctx.fs or an injected manuscriptFiles port',
        'RESEARCH_LOOP_MANUSCRIPT_ERROR',
      )
    }
    if (input.cwd === undefined || input.cwd.trim().length === 0) {
      throw new ResearchLoopError(
        'writeFiles requires a non-empty cwd',
        'RESEARCH_LOOP_INPUT_INVALID',
      )
    }
    for (const file of files) {
      await options.files.writeText(file.relativePath, file.content, input.cwd, input.signal)
      writtenPaths.push(file.relativePath)
    }
  }

  return {
    files,
    entries,
    claimsMap,
    writtenPaths,
  }
}
