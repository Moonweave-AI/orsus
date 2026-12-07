/**
 * Parsers for KiCad CLI ERC (`kicad-cli sch erc --format json`) and DRC (`kicad-cli pcb drc --format json`)
 * JSON reports, normalizing coordinates to millimeters and extracting rules, severities, nets, and references.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/kicad/report
 */

import { z } from 'zod'
import { PackHardwareError } from '../errors.ts'
import type { KicadFinding, KicadFindingItem, KicadReportSource, KicadReportSummary, KicadSeverity } from './types.ts'

const posSchema = z.object({
  x: z.number(),
  y: z.number(),
})

const rawItemSchema = z.object({
  description: z.string(),
  pos: posSchema,
  uuid: z.string().optional(),
  net: z.string().optional(),
  reference: z.string().optional(),
})

const rawViolationSchema = z.object({
  type: z.string().min(1),
  description: z.string(),
  severity: z.string(),
  items: z.array(rawItemSchema).default([]),
})

const ercSheetSchema = z.object({
  path: z.string().default('/'),
  uuid_path: z.string().optional(),
  violations: z.array(rawViolationSchema).default([]),
})

const ercReportSchema = z.object({
  source: z.string().default(''),
  kicad_version: z.string().default('unknown'),
  coordinate_units: z.string().default('mm'),
  sheets: z.array(ercSheetSchema),
})

const drcReportSchema = z.object({
  source: z.string().default(''),
  kicad_version: z.string().default('unknown'),
  coordinate_units: z.string().default('mm'),
  violations: z.array(rawViolationSchema).default([]),
  unconnected_items: z.array(rawViolationSchema).default([]),
  schematic_parity: z.array(rawViolationSchema).default([]),
})

function invalid(message: string, cause?: unknown): never {
  throw new PackHardwareError(`KiCad report invalid: ${message}`, 'KICAD_REPORT_INVALID', cause === undefined ? undefined : { cause })
}

function unitScaleToMm(units: string): number {
  const normalized = units.trim().toLowerCase()
  if (normalized === 'mm' || normalized === 'millimeters' || normalized === 'millimetres') return 1
  if (normalized === 'mils' || normalized === 'mil') return 0.0254
  if (normalized === 'in' || normalized === 'inch' || normalized === 'inches') return 25.4
  invalid(`unsupported coordinate_units "${units}"`)
}

function normalizeSeverity(raw: string): KicadSeverity {
  const value = raw.trim().toLowerCase()
  if (value === 'error') return 'error'
  if (value === 'warning') return 'warning'
  if (value === 'exclusion' || value === 'excluded' || value === 'ignore') return 'exclusion'
  return 'info'
}

/** Extract net name from explicit field or standard KiCad bracket notation (`Track [GND] on F.Cu`, `Pad 1 [VCC_3V3] of U1`). */
function extractNet(item: z.infer<typeof rawItemSchema>): string | undefined {
  if (item.net !== undefined && item.net.trim() !== '') return item.net.trim()
  const bracket = /\[([^\]]+)\]/u.exec(item.description)
  if (bracket?.[1] !== undefined && bracket[1].trim() !== '' && bracket[1].trim() !== '<no net>') {
    return bracket[1].trim()
  }
  const netKeyword = /\bnet\s+['"]?([a-z0-9_/.+-]+)['"]?/iu.exec(item.description)
  return netKeyword?.[1]
}

/** Extract component designator from explicit field or KiCad item description (`of U1`, `Symbol R12`). */
function extractReference(item: z.infer<typeof rawItemSchema>): string | undefined {
  if (item.reference !== undefined && item.reference.trim() !== '') return item.reference.trim()
  const match = /\b(?:of|symbol|footprint)\s+([A-Z]{1,4}\d+[A-Z]?)\b/iu.exec(item.description)
  return match?.[1]
}

function roundMm(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

function toFinding(
  source: KicadReportSource,
  violation: z.infer<typeof rawViolationSchema>,
  scale: number,
  sheet?: string,
): KicadFinding {
  const items: KicadFindingItem[] = violation.items.map((rawItem) => {
    const net = extractNet(rawItem)
    const reference = extractReference(rawItem)
    return {
      description: rawItem.description,
      xMm: roundMm(rawItem.pos.x * scale),
      yMm: roundMm(rawItem.pos.y * scale),
      ...(rawItem.uuid === undefined ? {} : { uuid: rawItem.uuid }),
      ...(net === undefined ? {} : { net }),
      ...(reference === undefined ? {} : { reference }),
    }
  })
  const nets = [...new Set(items.map(item => item.net).filter((net): net is string => net !== undefined))]
  const first = items[0]
  return {
    source,
    rule: violation.type,
    severity: normalizeSeverity(violation.severity),
    description: violation.description,
    ...(sheet === undefined ? {} : { sheet }),
    xMm: first?.xMm,
    yMm: first?.yMm,
    nets,
    items,
  }
}

function parseJsonInput(input: string, maxReportBytes: number): unknown {
  const bytes = Buffer.byteLength(input, 'utf8')
  if (bytes > maxReportBytes) {
    invalid(`report size ${bytes} bytes exceeds maxReportBytes (${maxReportBytes})`)
  }
  try {
    return JSON.parse(input)
  } catch (error: unknown) {
    invalid('input is not valid JSON', error)
  }
}

function summarize(
  source: KicadReportSource,
  sourceFile: string,
  kicadVersion: string,
  coordinateUnits: string,
  findings: readonly KicadFinding[],
): KicadReportSummary {
  let errorCount = 0
  let warningCount = 0
  let exclusionCount = 0
  for (const finding of findings) {
    if (finding.severity === 'error') errorCount += 1
    else if (finding.severity === 'warning') warningCount += 1
    else if (finding.severity === 'exclusion') exclusionCount += 1
  }
  return {
    source,
    sourceFile,
    kicadVersion,
    coordinateUnits,
    findings,
    errorCount,
    warningCount,
    exclusionCount,
    passed: errorCount === 0,
  }
}

/**
 * Parse a KiCad CLI ERC JSON report into structured findings with exact millimeter coordinates.
 * @param jsonText - raw JSON text emitted by `kicad-cli sch erc --format json`.
 * @param maxReportBytes - validated report size ceiling from pack configuration.
 * @returns structured ERC summary.
 * @throws PackHardwareError `KICAD_REPORT_INVALID` when JSON or ERC fields are malformed.
 */
export function parseKicadErcReport(jsonText: string, maxReportBytes: number): KicadReportSummary {
  const parsed = ercReportSchema.safeParse(parseJsonInput(jsonText, maxReportBytes))
  if (!parsed.success) invalid(`ERC schema mismatch: ${parsed.error.issues[0]?.message ?? 'unknown issue'}`)
  const data = parsed.data
  const scale = unitScaleToMm(data.coordinate_units)
  const findings: KicadFinding[] = []
  for (const sheet of data.sheets) {
    for (const violation of sheet.violations) {
      findings.push(toFinding('erc', violation, scale, sheet.path))
    }
  }
  return summarize('erc', data.source, data.kicad_version, data.coordinate_units, findings)
}

/**
 * Parse a KiCad CLI DRC JSON report into structured findings (including violations, unconnected items,
 * and schematic parity errors) with exact millimeter coordinates.
 * @param jsonText - raw JSON text emitted by `kicad-cli pcb drc --format json`.
 * @param maxReportBytes - validated report size ceiling from pack configuration.
 * @returns structured DRC summary.
 * @throws PackHardwareError `KICAD_REPORT_INVALID` when JSON or DRC fields are malformed.
 */
export function parseKicadDrcReport(jsonText: string, maxReportBytes: number): KicadReportSummary {
  const parsed = drcReportSchema.safeParse(parseJsonInput(jsonText, maxReportBytes))
  if (!parsed.success) invalid(`DRC schema mismatch: ${parsed.error.issues[0]?.message ?? 'unknown issue'}`)
  const data = parsed.data
  const scale = unitScaleToMm(data.coordinate_units)
  const findings: KicadFinding[] = [
    ...data.violations.map(violation => toFinding('drc', violation, scale)),
    ...data.unconnected_items.map(violation => toFinding('drc', violation, scale)),
    ...data.schematic_parity.map(violation => toFinding('drc', violation, scale)),
  ]
  return summarize('drc', data.source, data.kicad_version, data.coordinate_units, findings)
}
