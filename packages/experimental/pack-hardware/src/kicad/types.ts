/**
 * Data types for KiCad ERC/DRC reports, Gerber fabrication layer validation, and BOM consistency checks.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/kicad/types
 */

/** Report category produced by KiCad CLI. */
export type KicadReportSource = 'erc' | 'drc'

/** Normalized severity level across ERC and DRC reports. */
export type KicadSeverity = 'error' | 'warning' | 'exclusion' | 'info'

/** One board or schematic item implicated in a KiCad violation, with millimeter coordinates. */
export interface KicadFindingItem {
  /** KiCad item description string. */
  readonly description: string
  /** Item X coordinate normalized to millimeters. */
  readonly xMm: number
  /** Item Y coordinate normalized to millimeters. */
  readonly yMm: number
  /** Optional schematic or PCB element UUID. */
  readonly uuid?: string | undefined
  /** Extracted net name when present in the item payload or description. */
  readonly net?: string | undefined
  /** Extracted component reference designator (for example `U1` or `R12`) when present. */
  readonly reference?: string | undefined
}

/** One structured ERC or DRC violation with coordinates, rule name, severity, and nets. */
export interface KicadFinding {
  /** Whether the finding originated in ERC or DRC. */
  readonly source: KicadReportSource
  /** KiCad rule or violation type identifier (for example `clearance` or `pin_not_connected`). */
  readonly rule: string
  /** Normalized severity level. */
  readonly severity: KicadSeverity
  /** Human-readable violation summary. */
  readonly description: string
  /** Schematic sheet path for ERC findings. */
  readonly sheet?: string | undefined
  /** Primary X coordinate in millimeters (taken from the first implicated item). */
  readonly xMm: number | undefined
  /** Primary Y coordinate in millimeters (taken from the first implicated item). */
  readonly yMm: number | undefined
  /** Deduplicated net names associated with the violation. */
  readonly nets: readonly string[]
  /** All implicated items with exact `(x, y)` millimeter coordinates. */
  readonly items: readonly KicadFindingItem[]
}

/** Structured summary of a parsed KiCad ERC or DRC JSON report. */
export interface KicadReportSummary {
  /** Report kind (`erc` or `drc`). */
  readonly source: KicadReportSource
  /** Source schematic or board filename recorded in the report. */
  readonly sourceFile: string
  /** KiCad version string reported by `kicad-cli`. */
  readonly kicadVersion: string
  /** Original coordinate unit declared in the report (`mm`, `mils`, or `in`). */
  readonly coordinateUnits: string
  /** All parsed findings in report order. */
  readonly findings: readonly KicadFinding[]
  /** Count of findings with severity `error`. */
  readonly errorCount: number
  /** Count of findings with severity `warning`. */
  readonly warningCount: number
  /** Count of findings with severity `exclusion`. */
  readonly exclusionCount: number
  /** True when `errorCount === 0`. */
  readonly passed: boolean
}

/** Result of checking a Gerber and Excellon drill output directory for required fabrication layers. */
export interface GerberValidationResult {
  /** Required layers found, in canonical layer names. */
  readonly presentLayers: readonly string[]
  /** Required layers absent from the file set. */
  readonly missingLayers: readonly string[]
  /** Map from canonical layer name to matched filenames. */
  readonly layerFiles: Readonly<Record<string, readonly string[]>>
  /** Filenames that matched no known Gerber or drill layer pattern. */
  readonly unclassifiedFiles: readonly string[]
  /** True when every required layer is present. */
  readonly passed: boolean
}

/** One normalized bill-of-materials row. */
export interface BomEntry {
  /** Reference designators expanded from the row (for example `['R1', 'R2']`). */
  readonly references: readonly string[]
  /** Component value (for example `10k` or `STM32G431CBU6`). */
  readonly value: string
  /** KiCad footprint identifier (for example `Resistor_SMD:R_0603_1608Metric`). */
  readonly footprint: string
  /** Declared quantity on the BOM row. */
  readonly quantity: number
  /** True when the row is marked Do Not Populate (`DNP`). */
  readonly dnp: boolean
  /** Optional manufacturer part number. */
  readonly mpn?: string | undefined
}

/** Category of BOM consistency defect. */
export type BomIssueKind =
  | 'empty-reference'
  | 'missing-value'
  | 'missing-footprint'
  | 'duplicate-reference'
  | 'quantity-mismatch'

/** One detected BOM validation defect. */
export interface BomValidationIssue {
  /** Defect category. */
  readonly kind: BomIssueKind
  /** Reference designator or row identifier. */
  readonly reference: string
  /** Actionable explanation of the defect. */
  readonly message: string
}

/** Aggregate BOM validation summary. */
export interface BomValidationResult {
  /** Normalized BOM rows. */
  readonly entries: readonly BomEntry[]
  /** Total populated component count across non-DNP rows. */
  readonly totalPopulatedParts: number
  /** Number of BOM rows parsed. */
  readonly lineCount: number
  /** Detected consistency issues. */
  readonly issues: readonly BomValidationIssue[]
  /** True when `issues.length === 0`. */
  readonly passed: boolean
}
