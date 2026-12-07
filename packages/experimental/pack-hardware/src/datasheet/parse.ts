/**
 * Structured datasheet extractor over S2-10 parsed Markdown and Markdown tables: parses pinouts,
 * absolute maximum and recommended ratings, timing tables, and register bitfield maps with every
 * extracted value linked to its source page locator for `ctx.evidence`.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/datasheet/parse
 */

import { createHash } from 'node:crypto'
import type { EvidenceService, SourceRecord } from '@moonweaveai/cantilune-experimental-evidence'
import { PackHardwareError } from '../errors.ts'
import type {
  DatasheetSpec,
  ElectricalRating,
  EvidenceLocator,
  PinDirection,
  PinoutEntry,
  RatingCategory,
  RegisterBitfield,
  RegisterDefinition,
  TimingParameter,
} from './types.ts'

/** Options for {@link parseDatasheetMarkdown}. */
export interface ParseDatasheetOptions {
  /** Workspace-relative or agent path to the source datasheet document. */
  readonly sourceFile: string
  /** Optional lowercase SHA-256 hash of the source PDF or document bytes; computed over markdown when omitted. */
  readonly contentHash?: string | undefined
  /** Maximum accepted markdown payload size in bytes from validated configuration. */
  readonly maxReportBytes: number
}

function invalid(message: string): never {
  throw new PackHardwareError(`Datasheet extraction error: ${message}`, 'DATASHEET_INVALID')
}

function parseIntLiteral(raw: string): number | undefined {
  const cleaned = raw.trim().replace(/_/gu, '')
  if (cleaned === '' || cleaned === '-' || cleaned.toLowerCase() === 'n/a') return undefined
  if (/^0x[0-9a-f]+$/iu.test(cleaned)) return Number.parseInt(cleaned.slice(2), 16)
  if (/^0b[01]+$/iu.test(cleaned)) return Number.parseInt(cleaned.slice(2), 2)
  if (/^\d+$/u.test(cleaned)) return Number.parseInt(cleaned, 10)
  return undefined
}

function normalizePinDirection(raw: string): PinDirection {
  const value = raw.trim().toLowerCase()
  if (value === 'in' || value === 'input' || value === 'i') return 'in'
  if (value === 'out' || value === 'output' || value === 'o') return 'out'
  if (value === 'inout' || value === 'i/o' || value === 'io' || value === 'bidirectional') return 'inout'
  if (value === 'power' || value === 'pwr' || value === 'supply' || value === 'vdd') return 'power'
  if (value === 'ground' || value === 'gnd' || value === 'vss') return 'ground'
  if (value === 'analog' || value === 'a') return 'analog'
  return 'nc'
}

function toNanoseconds(raw: string | undefined, unit: string): number | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === '-' || trimmed.toLowerCase() === 'n/a') return undefined
  const numeric = Number(trimmed)
  if (!Number.isFinite(numeric)) return undefined
  const u = unit.trim().toLowerCase()
  if (u === 'ps') return numeric / 1000
  if (u === 'ns') return numeric
  if (u === 'us' || u === 'µs' || u === 'μs') return numeric * 1000
  if (u === 'ms') return numeric * 1_000_000
  if (u === 's') return numeric * 1_000_000_000
  return undefined
}

function cleanOptionalCell(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  return trimmed === '' || trimmed === '-' || trimmed === '—' || trimmed.toLowerCase() === 'n/a' ? undefined : trimmed
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/u, '').replace(/\|$/u, '')
  return trimmed.split('|').map(cell => cell.trim())
}

function isSeparatorRow(line: string): boolean {
  const cells = splitMarkdownRow(line)
  return cells.length > 0 && cells.every(cell => /^:?-{2,}:?$/u.test(cell))
}

interface ParsedTable {
  readonly headers: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly endIndex: number
}

function readMarkdownTable(lines: readonly string[], startIndex: number): ParsedTable | undefined {
  const headerLine = lines[startIndex]
  const sepLine = lines[startIndex + 1]
  if (headerLine === undefined || sepLine === undefined) return undefined
  if (!headerLine.includes('|') || !isSeparatorRow(sepLine)) return undefined
  const headers = splitMarkdownRow(headerLine).map(header => header.toLowerCase().replace(/[^a-z0-9]/gu, ''))
  const rows: string[][] = []
  let cursor = startIndex + 2
  while (cursor < lines.length) {
    const line = lines[cursor]?.trim() ?? ''
    if (line === '' || !line.includes('|')) break
    rows.push(splitMarkdownRow(line))
    cursor += 1
  }
  return { headers, rows, endIndex: cursor - 1 }
}

function parseBitRange(raw: string, widthBits: number): { readonly msb: number; readonly lsb: number } {
  const cleaned = raw.trim().replace(/^\[|\]$/gu, '')
  const range = /^(\d+)\s*:\s*(\d+)$/u.exec(cleaned)
  if (range !== null) {
    const msb = Number.parseInt(range[1] ?? '', 10)
    const lsb = Number.parseInt(range[2] ?? '', 10)
    if (msb < lsb || lsb < 0 || msb >= widthBits) {
      invalid(`bit range "${raw}" is out of bounds for ${widthBits}-bit register`)
    }
    return { msb, lsb }
  }
  const single = /^(\d+)$/u.exec(cleaned)
  if (single !== null) {
    const bit = Number.parseInt(single[1] ?? '', 10)
    if (bit < 0 || bit >= widthBits) invalid(`bit index "${raw}" is out of bounds for ${widthBits}-bit register`)
    return { msb: bit, lsb: bit }
  }
  invalid(`unrecognized register bit range "${raw}"`)
}

function parsePageMarker(line: string): number | undefined {
  const comment = /^<!--\s*page\s*[:=]?\s*(\d+)\s*-->$/iu.exec(line)
  if (comment !== null) return Number.parseInt(comment[1] ?? '', 10)
  const bracket = /^\[page\s+(\d+)\]$/iu.exec(line)
  if (bracket !== null) return Number.parseInt(bracket[1] ?? '', 10)
  const heading = /^#{1,6}\s+page\s+(\d+)\b/iu.exec(line)
  if (heading !== null) return Number.parseInt(heading[1] ?? '', 10)
  return undefined
}

function buildLocator(
  sourceFile: string,
  contentHash: string,
  page: number,
  section: string,
  excerpt: string,
): EvidenceLocator {
  if (!Number.isInteger(page) || page < 1) invalid(`invalid source page number "${page}"`)
  return {
    sourceFile,
    contentHash,
    page,
    ...(section === '' ? {} : { section }),
    excerpt,
  }
}

interface RegisterHeaderMeta {
  readonly name: string
  readonly offset: number
  readonly widthBits: number
  readonly resetValue?: number | undefined
  readonly description: string
}

function parseRegisterHeading(headingText: string): RegisterHeaderMeta | undefined {
  // Matches headings like: "Register: CTRL (Offset: 0x00, Width: 32, Reset: 0x00000001) — Control register"
  const match = /^Register:\s*([a-z_][a-z0-9_]*)\s*\(([^)]+)\)(?:\s*[-—:]\s*(.*))?$/iu.exec(headingText.trim())
  if (match === null) return undefined
  const name = (match[1] ?? '').toUpperCase()
  const meta = match[2] ?? ''
  const description = (match[3] ?? '').trim()
  const offsetMatch = /offset\s*[:=]\s*(0x[0-9a-f]+|\d+)/iu.exec(meta)
  if (offsetMatch === null) invalid(`register "${name}" heading is missing an Offset`)
  const offset = parseIntLiteral(offsetMatch[1] ?? '')
  if (offset === undefined || offset < 0) invalid(`register "${name}" has an invalid Offset`)
  const widthMatch = /width\s*[:=]\s*(\d+)/iu.exec(meta)
  const widthBits = widthMatch === null ? 32 : Number.parseInt(widthMatch[1] ?? '32', 10)
  if (widthBits !== 8 && widthBits !== 16 && widthBits !== 32) {
    invalid(`register "${name}" width ${widthBits} must be 8, 16, or 32`)
  }
  const resetMatch = /reset\s*[:=]\s*(0x[0-9a-f]+|0b[01]+|\d+)/iu.exec(meta)
  const resetValue = resetMatch === null ? undefined : parseIntLiteral(resetMatch[1] ?? '')
  return { name, offset, widthBits, resetValue, description }
}

/**
 * Parse S2-10 datasheet Markdown and Markdown tables into a validated {@link DatasheetSpec} with
 * page-level evidence locators on every extracted pin, electrical rating, timing entry, register, and bitfield.
 * @param markdown - parsed datasheet Markdown containing page markers (`<!-- page: N -->`, `[Page N]`, or table `Page` columns).
 * @param options - source file path, optional SHA-256 content hash, and byte ceiling.
 * @returns validated structured datasheet specification.
 * @throws PackHardwareError `DATASHEET_INVALID` when size limits are exceeded, required fields are missing, or register bitfields overlap.
 */
export function parseDatasheetMarkdown(markdown: string, options: ParseDatasheetOptions): DatasheetSpec {
  const bytes = Buffer.byteLength(markdown, 'utf8')
  if (bytes > options.maxReportBytes) {
    invalid(`datasheet markdown (${bytes} bytes) exceeds maxReportBytes (${options.maxReportBytes})`)
  }
  const contentHash = options.contentHash ?? createHash('sha256').update(markdown, 'utf8').digest('hex')
  const lines = markdown.split(/\r?\n/u)

  let partNumber = ''
  let baseAddress: number | undefined
  let currentPage = 1
  let currentSection = ''
  let activeRegister: { readonly meta: RegisterHeaderMeta; readonly page: number; readonly section: string } | undefined

  const pinout: PinoutEntry[] = []
  const ratings: ElectricalRating[] = []
  const timing: TimingParameter[] = []
  const registers: RegisterDefinition[] = []

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? '').trim()
    if (trimmed.length === 0) continue

    const markerPage = parsePageMarker(trimmed)
    if (markerPage !== undefined) {
      currentPage = markerPage
      continue
    }

    const baseMatch = /^Base\s+Address\s*[:=]\s*(0x[0-9a-f]+|\d+)/iu.exec(trimmed)
    if (baseMatch !== null) {
      baseAddress = parseIntLiteral(baseMatch[1] ?? '')
      continue
    }

    const partMatch = /^Part\s+Number\s*[:=]\s*(.+)$/iu.exec(trimmed)
    if (partMatch !== null) {
      partNumber = (partMatch[1] ?? '').trim()
      continue
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/u.exec(trimmed)
    if (headingMatch !== null) {
      const level = (headingMatch[1] ?? '').length
      const headingText = (headingMatch[2] ?? '').trim()
      if (level === 1 && partNumber === '') partNumber = headingText
      currentSection = headingText
      const regMeta = parseRegisterHeading(headingText)
      activeRegister = regMeta === undefined ? undefined : { meta: regMeta, page: currentPage, section: headingText }
      continue
    }

    const table = readMarkdownTable(lines, index)
    if (table === undefined) continue
    index = table.endIndex

    const col = (candidates: readonly string[]): number => table.headers.findIndex(header => candidates.includes(header))
    const pageCol = col(['page', 'pg', 'p'])
    const rowPage = (cells: readonly string[]): number => {
      if (pageCol >= 0) {
        const parsed = parseIntLiteral(cells[pageCol] ?? '')
        if (parsed !== undefined) return parsed
      }
      return currentPage
    }

    // 1. Register bitfield map table (under a Register: ... heading or table with Bits + Field/Name columns).
    const bitsCol = col(['bits', 'bit', 'bitrange'])
    const fieldCol = col(['field', 'name', 'bitfield'])
    if (activeRegister !== undefined && bitsCol >= 0 && fieldCol >= 0) {
      const accessCol = col(['access', 'rw', 'type'])
      const resetCol = col(['reset', 'default', 'resetvalue'])
      const descCol = col(['description', 'desc', 'function'])
      const fields: RegisterBitfield[] = []
      const occupiedBits = new Map<number, string>()
      for (const row of table.rows) {
        const fieldName = (row[fieldCol] ?? '').trim().toUpperCase()
        if (fieldName === '' || fieldName === 'RESERVED' || fieldName === 'RES') continue
        if (!/^[A-Z_][A-Z0-9_]*$/u.test(fieldName)) {
          invalid(`invalid C identifier for bitfield "${fieldName}" in register ${activeRegister.meta.name}`)
        }
        const { msb, lsb } = parseBitRange(row[bitsCol] ?? '', activeRegister.meta.widthBits)
        for (let bit = lsb; bit <= msb; bit += 1) {
          const prior = occupiedBits.get(bit)
          if (prior !== undefined) {
            invalid(`bit ${bit} overlaps between fields "${prior}" and "${fieldName}" in register ${activeRegister.meta.name}`)
          }
          occupiedBits.set(bit, fieldName)
        }
        const access = accessCol >= 0 ? (row[accessCol] ?? 'RW').trim() : 'RW'
        const resetValue = resetCol >= 0 ? parseIntLiteral(row[resetCol] ?? '') : undefined
        const description = descCol >= 0 ? (row[descCol] ?? '').trim() : ''
        const page = rowPage(row)
        fields.push({
          name: fieldName,
          msb,
          lsb,
          width: msb - lsb + 1,
          access,
          ...(resetValue === undefined ? {} : { resetValue }),
          description,
          evidence: buildLocator(options.sourceFile, contentHash, page, activeRegister.section, `${activeRegister.meta.name}.${fieldName} [${msb}:${lsb}]`),
        })
      }
      fields.sort((left, right) => left.lsb - right.lsb)
      registers.push({
        name: activeRegister.meta.name,
        offset: activeRegister.meta.offset,
        widthBits: activeRegister.meta.widthBits,
        ...(activeRegister.meta.resetValue === undefined ? {} : { resetValue: activeRegister.meta.resetValue }),
        description: activeRegister.meta.description,
        fields,
        evidence: buildLocator(
          options.sourceFile,
          contentHash,
          activeRegister.page,
          activeRegister.section,
          `${activeRegister.meta.name} @ 0x${activeRegister.meta.offset.toString(16).toUpperCase()}`,
        ),
      })
      activeRegister = undefined
      continue
    }

    // 2. Pinout table
    const pinCol = col(['pin', 'pinno', 'pinnumber', 'ball'])
    const pinNameCol = col(['name', 'signal', 'pinname'])
    if (pinCol >= 0 && pinNameCol >= 0) {
      const dirCol = col(['direction', 'dir', 'type', 'io'])
      const descCol = col(['description', 'desc', 'function'])
      for (const row of table.rows) {
        const pin = (row[pinCol] ?? '').trim()
        const name = (row[pinNameCol] ?? '').trim()
        if (pin === '' || name === '') continue
        const direction = normalizePinDirection(dirCol >= 0 ? (row[dirCol] ?? '') : '')
        const description = descCol >= 0 ? (row[descCol] ?? '').trim() : ''
        const page = rowPage(row)
        pinout.push({
          pin,
          name,
          direction,
          description,
          evidence: buildLocator(options.sourceFile, contentHash, page, currentSection, `Pin ${pin} (${name}): ${direction}`),
        })
      }
      continue
    }

    // 3. Ratings & Timing tables (Parameter + Symbol + Min/Typ/Max + Unit)
    const paramCol = col(['parameter', 'param', 'characteristic'])
    const symbolCol = col(['symbol', 'sym'])
    const unitCol = col(['unit', 'units'])
    if (paramCol >= 0 && symbolCol >= 0 && unitCol >= 0) {
      const minCol = col(['min', 'minimum'])
      const typCol = col(['typ', 'typical', 'nom', 'nominal'])
      const maxCol = col(['max', 'maximum'])
      const condCol = col(['conditions', 'condition', 'notes', 'testconditions'])
      const sectionLower = currentSection.toLowerCase()
      const isTiming = sectionLower.includes('timing') || sectionLower.includes('switching') || sectionLower.includes('ac characteristics')
      const category: RatingCategory = sectionLower.includes('absolute') ? 'absolute-max' : 'recommended'

      for (const row of table.rows) {
        const parameter = (row[paramCol] ?? '').trim()
        const symbol = (row[symbolCol] ?? '').trim()
        const unit = (row[unitCol] ?? '').trim()
        if (parameter === '' || symbol === '') continue
        const rawMin = minCol >= 0 ? cleanOptionalCell(row[minCol]) : undefined
        const rawTyp = typCol >= 0 ? cleanOptionalCell(row[typCol]) : undefined
        const rawMax = maxCol >= 0 ? cleanOptionalCell(row[maxCol]) : undefined
        const conditions = condCol >= 0 ? cleanOptionalCell(row[condCol]) : undefined
        const page = rowPage(row)
        const excerpt = `${symbol} (${parameter}): min=${rawMin ?? '-'} typ=${rawTyp ?? '-'} max=${rawMax ?? '-'} ${unit}`.trim()
        const evidence = buildLocator(options.sourceFile, contentHash, page, currentSection, excerpt)

        if (isTiming) {
          const minNs = toNanoseconds(rawMin, unit)
          const typNs = toNanoseconds(rawTyp, unit)
          const maxNs = toNanoseconds(rawMax, unit)
          timing.push({
            parameter,
            symbol,
            ...(minNs === undefined ? {} : { minNs }),
            ...(typNs === undefined ? {} : { typNs }),
            ...(maxNs === undefined ? {} : { maxNs }),
            ...(rawMin === undefined ? {} : { rawMin }),
            ...(rawTyp === undefined ? {} : { rawTyp }),
            ...(rawMax === undefined ? {} : { rawMax }),
            unit,
            ...(conditions === undefined ? {} : { conditions }),
            evidence,
          })
        } else {
          ratings.push({
            parameter,
            symbol,
            category,
            ...(rawMin === undefined ? {} : { min: rawMin }),
            ...(rawTyp === undefined ? {} : { typ: rawTyp }),
            ...(rawMax === undefined ? {} : { max: rawMax }),
            unit,
            ...(conditions === undefined ? {} : { conditions }),
            evidence,
          })
        }
      }
    }
  }

  if (partNumber === '') invalid('datasheet markdown must declare a Part Number or top-level # heading')
  if (pinout.length === 0 && ratings.length === 0 && timing.length === 0 && registers.length === 0) {
    invalid('no pinout, rating, timing, or register tables were extracted from datasheet markdown')
  }
  return {
    partNumber,
    sourceFile: options.sourceFile,
    contentHash,
    ...(baseAddress === undefined ? {} : { baseAddress }),
    pinout,
    ratings,
    timing,
    registers,
  }
}

/**
 * Record every distinct page locator in an extracted {@link DatasheetSpec} as a `file` source in `ctx.evidence`.
 * @param evidence - mounted evidence ledger (`addSource`).
 * @param spec - extracted datasheet specification.
 * @returns recorded source records, one per distinct `(page, section, excerpt)` locator.
 */
export async function recordDatasheetEvidence(
  evidence: Pick<EvidenceService, 'addSource'>,
  spec: DatasheetSpec,
): Promise<readonly SourceRecord[]> {
  const locators: EvidenceLocator[] = [
    ...spec.pinout.map(item => item.evidence),
    ...spec.ratings.map(item => item.evidence),
    ...spec.timing.map(item => item.evidence),
    ...spec.registers.flatMap(reg => [reg.evidence, ...reg.fields.map(field => field.evidence)]),
  ]
  const seen = new Set<string>()
  const records: SourceRecord[] = []
  for (const locator of locators) {
    const hash = locator.contentHash ?? spec.contentHash
    if (hash === undefined) continue
    const key = `${locator.sourceFile}#p${locator.page}#${locator.section ?? ''}#${locator.excerpt ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    const record = await evidence.addSource({
      kind: 'file',
      locator: locator.sourceFile,
      contentHash: hash as Parameters<EvidenceService['addSource']>[0]['contentHash'],
      page: locator.page,
      ...(locator.section === undefined ? {} : { section: locator.section }),
      ...(locator.excerpt === undefined ? {} : { excerpt: locator.excerpt }),
    })
    records.push(record)
  }
  return records
}
