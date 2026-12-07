/**
 * Fabrication release checks: Gerber and Excellon drill layer completeness validation and
 * BOM part, footprint, duplicate-designator, and quantity consistency validation.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/kicad/fab
 */

import { basename } from 'node:path'
import { PackHardwareError } from '../errors.ts'
import type { BomEntry, BomValidationIssue, BomValidationResult, GerberValidationResult } from './types.ts'

interface LayerRule {
  readonly layer: string
  readonly pattern: RegExp
}

const GERBER_LAYER_RULES: readonly LayerRule[] = [
  { layer: 'F.Cu', pattern: /(?:[-_.]f[_.]cu\.gbr$|\.gtl$)/iu },
  { layer: 'B.Cu', pattern: /(?:[-_.]b[_.]cu\.gbr$|\.gbl$)/iu },
  { layer: 'In1.Cu', pattern: /(?:[-_.]in1[_.]cu\.gbr$|\.g1$|\.gl2$)/iu },
  { layer: 'In2.Cu', pattern: /(?:[-_.]in2[_.]cu\.gbr$|\.g2$|\.gl3$)/iu },
  { layer: 'F.Mask', pattern: /(?:[-_.]f[_.]mask\.gbr$|\.gts$)/iu },
  { layer: 'B.Mask', pattern: /(?:[-_.]b[_.]mask\.gbr$|\.gbs$)/iu },
  { layer: 'F.SilkS', pattern: /(?:[-_.]f[_.]silk(?:s|screen)?\.gbr$|\.gto$)/iu },
  { layer: 'B.SilkS', pattern: /(?:[-_.]b[_.]silk(?:s|screen)?\.gbr$|\.gbo$)/iu },
  { layer: 'F.Paste', pattern: /(?:[-_.]f[_.]paste\.gbr$|\.gtp$)/iu },
  { layer: 'B.Paste', pattern: /(?:[-_.]b[_.]paste\.gbr$|\.gbp$)/iu },
  { layer: 'Edge.Cuts', pattern: /(?:[-_.]edge[_.]cuts\.gbr$|\.gm1$|\.gko$)/iu },
  { layer: 'Drill', pattern: /(?:\.drl$|\.xln$|\.exc$|[-_.]drill\.(?:txt|gbr)$)/iu },
]

function classifyGerberFile(filePath: string): string | undefined {
  const file = basename(filePath.trim())
  if (file.length === 0) return undefined
  for (const rule of GERBER_LAYER_RULES) {
    if (rule.pattern.test(file)) return rule.layer
  }
  return undefined
}

/**
 * Validate that a set of exported Gerber and Excellon drill filenames includes every required fabrication layer.
 * @param files - list of exported filenames or paths.
 * @param requiredLayers - canonical layer names required by configuration (for example `F.Cu`, `Edge.Cuts`, `Drill`).
 * @returns matched layers, missing layers, unclassified files, and pass/fail verdict.
 */
export function validateGerberSet(
  files: readonly string[],
  requiredLayers: readonly string[],
): GerberValidationResult {
  const layerMap = new Map<string, string[]>()
  const unclassifiedFiles: string[] = []
  for (const file of files) {
    const layer = classifyGerberFile(file)
    if (layer === undefined) {
      unclassifiedFiles.push(file)
    } else {
      const list = layerMap.get(layer)
      if (list === undefined) layerMap.set(layer, [file])
      else list.push(file)
    }
  }
  const presentLayers: string[] = []
  const missingLayers: string[] = []
  for (const required of requiredLayers) {
    if (layerMap.has(required)) presentLayers.push(required)
    else missingLayers.push(required)
  }
  const layerFiles: Record<string, readonly string[]> = {}
  for (const [layer, matched] of layerMap.entries()) {
    layerFiles[layer] = matched
  }
  return {
    presentLayers,
    missingLayers,
    layerFiles,
    unclassifiedFiles,
    passed: missingLayers.length === 0,
  }
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let inQuotes = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') {
      if (inQuotes && line[index + 1] === '"') {
        current += '"'
        index += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (char === ',' && !inQuotes) {
      cells.push(current.trim())
      current = ''
    } else {
      current += char ?? ''
    }
  }
  cells.push(current.trim())
  return cells
}

function splitReferences(raw: string): string[] {
  return raw
    .split(/[\s,;]+/u)
    .map(token => token.trim())
    .filter(Boolean)
}

function parseDnpFlag(raw: string | undefined): boolean {
  if (raw === undefined) return false
  const normalized = raw.trim().toLowerCase()
  return normalized === 'dnp' || normalized === 'true' || normalized === 'yes' || normalized === '1'
}

/**
 * Parse a KiCad CSV bill of materials and validate reference uniqueness, non-empty values and footprints,
 * and agreement between declared row quantities and listed reference designators.
 * @param csvText - UTF-8 CSV BOM text with a header row containing Reference, Value, Footprint, and optional Qty/DNP/MPN columns.
 * @param maxReportBytes - validated report size ceiling from pack configuration.
 * @returns normalized BOM entries, totals, detected issues, and pass/fail verdict.
 * @throws PackHardwareError `KICAD_REPORT_INVALID` when the CSV is empty, oversized, or lacks a Reference column.
 */
export function validateBomCsv(csvText: string, maxReportBytes: number): BomValidationResult {
  const byteLength = Buffer.byteLength(csvText, 'utf8')
  if (byteLength > maxReportBytes) {
    throw new PackHardwareError(`BOM CSV (${byteLength} bytes) exceeds maxReportBytes (${maxReportBytes})`, 'KICAD_REPORT_INVALID')
  }
  const lines = csvText.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  if (lines.length < 2) {
    throw new PackHardwareError('BOM CSV must contain a header row and at least one part row', 'KICAD_REPORT_INVALID')
  }

  const headers = parseCsvLine(lines[0] ?? '').map(header => header.toLowerCase().replace(/[^a-z0-9]/gu, ''))
  const findCol = (names: readonly string[]): number => headers.findIndex(header => names.includes(header))
  const refCol = findCol(['reference', 'references', 'designator', 'designators', 'ref', 'refs'])
  const valueCol = findCol(['value', 'val', 'part'])
  const footprintCol = findCol(['footprint', 'package', 'pcbfootprint'])
  const qtyCol = findCol(['qty', 'quantity', 'count'])
  const dnpCol = findCol(['dnp', 'donotpopulate', 'exclude'])
  const mpnCol = findCol(['mpn', 'manufacturerpartnumber', 'partnumber'])

  if (refCol < 0) {
    throw new PackHardwareError('BOM CSV header must contain a Reference/Designator column', 'KICAD_REPORT_INVALID')
  }

  const entries: BomEntry[] = []
  const issues: BomValidationIssue[] = []
  const seenRefs = new Map<string, number>()
  let totalPopulatedParts = 0

  for (let rowIndex = 1; rowIndex < lines.length; rowIndex += 1) {
    const cells = parseCsvLine(lines[rowIndex] ?? '')
    const rawRefs = cells[refCol] ?? ''
    const references = splitReferences(rawRefs)
    const value = valueCol >= 0 ? (cells[valueCol] ?? '').trim() : ''
    const footprint = footprintCol >= 0 ? (cells[footprintCol] ?? '').trim() : ''
    const dnp = dnpCol >= 0 ? parseDnpFlag(cells[dnpCol]) : false
    const mpn = mpnCol >= 0 && (cells[mpnCol] ?? '').trim() !== '' ? (cells[mpnCol] ?? '').trim() : undefined

    const rawQty = qtyCol >= 0 ? (cells[qtyCol] ?? '').trim() : ''
    const parsedQty = rawQty === '' ? references.length : Number(rawQty)
    const quantity = Number.isInteger(parsedQty) && parsedQty >= 0 ? parsedQty : -1

    const rowLabel = references[0] ?? `row:${rowIndex + 1}`
    if (references.length === 0) {
      issues.push({ kind: 'empty-reference', reference: rowLabel, message: `Row ${rowIndex + 1} lists no reference designators.` })
    }
    if (!dnp && value === '') {
      issues.push({ kind: 'missing-value', reference: rowLabel, message: `Populated part ${rowLabel} is missing a Value.` })
    }
    if (!dnp && footprint === '') {
      issues.push({ kind: 'missing-footprint', reference: rowLabel, message: `Populated part ${rowLabel} is missing a Footprint.` })
    }
    if (qtyCol >= 0 && (quantity !== references.length)) {
      issues.push({
        kind: 'quantity-mismatch',
        reference: rowLabel,
        message: `Row ${rowIndex + 1} (${rowLabel}) declares Qty=${rawQty || 'invalid'} but lists ${references.length} reference(s).`,
      })
    }
    for (const ref of references) {
      const priorRow = seenRefs.get(ref)
      if (priorRow !== undefined) {
        issues.push({
          kind: 'duplicate-reference',
          reference: ref,
          message: `Reference designator "${ref}" appears on both row ${priorRow} and row ${rowIndex + 1}.`,
        })
      } else {
        seenRefs.set(ref, rowIndex + 1)
      }
    }

    const effectiveQty = quantity >= 0 ? quantity : references.length
    if (!dnp) totalPopulatedParts += effectiveQty
    entries.push({
      references,
      value,
      footprint,
      quantity: effectiveQty,
      dnp,
      ...(mpn === undefined ? {} : { mpn }),
    })
  }

  return {
    entries,
    totalPopulatedParts,
    lineCount: entries.length,
    issues,
    passed: issues.length === 0,
  }
}
