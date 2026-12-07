/**
 * Data types for extracted datasheet specifications (pinouts, absolute maximum and recommended ratings,
 * timing tables, and register bitfield maps) with page-level evidence locators for `ctx.evidence`.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/datasheet/types
 */

/** Page-level source locator tying every extracted datasheet value back to its document page. */
export interface EvidenceLocator {
  /** Workspace-relative or agent-environment path of the parsed datasheet file. */
  readonly sourceFile: string
  /** Optional lowercase SHA-256 hash of the source datasheet PDF or markdown bytes. */
  readonly contentHash?: string | undefined
  /** One-based page number where the value appears. */
  readonly page: number
  /** Section heading containing the extracted value. */
  readonly section?: string | undefined
  /** Quoted source excerpt supporting the extracted value. */
  readonly excerpt?: string | undefined
}

/** Normalized pin direction category. */
export type PinDirection = 'in' | 'out' | 'inout' | 'power' | 'ground' | 'nc' | 'analog'

/** One extracted device pin definition. */
export interface PinoutEntry {
  /** Package pin number or ball designator (for example `1` or `A4`). */
  readonly pin: string
  /** Signal name on the pin (for example `VDD`, `SPI_SCK`, `NRST`). */
  readonly name: string
  /** Normalized pin direction. */
  readonly direction: PinDirection
  /** Functional description from the pinout table. */
  readonly description: string
  /** Source page locator for evidence recording. */
  readonly evidence: EvidenceLocator
}

/** Whether a rating is an absolute maximum limit or a recommended operating condition. */
export type RatingCategory = 'absolute-max' | 'recommended'

/** One extracted electrical rating row. */
export interface ElectricalRating {
  /** Parameter description (for example `Supply voltage`). */
  readonly parameter: string
  /** Datasheet symbol (for example `VDD`, `TJ`). */
  readonly symbol: string
  /** Rating category (`absolute-max` or `recommended`). */
  readonly category: RatingCategory
  /** Minimum value text when stated. */
  readonly min?: string | undefined
  /** Typical value text when stated. */
  readonly typ?: string | undefined
  /** Maximum value text when stated. */
  readonly max?: string | undefined
  /** Engineering unit (for example `V`, `mA`, `°C`). */
  readonly unit: string
  /** Optional test or operating condition notes. */
  readonly conditions?: string | undefined
  /** Source page locator for evidence recording. */
  readonly evidence: EvidenceLocator
}

/** One extracted timing specification row with optional nanosecond normalization. */
export interface TimingParameter {
  /** Parameter name (for example `SPI clock setup time`). */
  readonly parameter: string
  /** Timing symbol (for example `tSU`, `tH`, `tPD`). */
  readonly symbol: string
  /** Minimum value converted to nanoseconds when numeric and time-valued. */
  readonly minNs?: number | undefined
  /** Typical value converted to nanoseconds when numeric and time-valued. */
  readonly typNs?: number | undefined
  /** Maximum value converted to nanoseconds when numeric and time-valued. */
  readonly maxNs?: number | undefined
  /** Raw minimum text from the datasheet table. */
  readonly rawMin?: string | undefined
  /** Raw typical text from the datasheet table. */
  readonly rawTyp?: string | undefined
  /** Raw maximum text from the datasheet table. */
  readonly rawMax?: string | undefined
  /** Engineering unit from the table (for example `ns`, `ps`, `us`, `MHz`). */
  readonly unit: string
  /** Optional conditions text. */
  readonly conditions?: string | undefined
  /** Source page locator for evidence recording. */
  readonly evidence: EvidenceLocator
}

/** One extracted bitfield inside a memory-mapped hardware register. */
export interface RegisterBitfield {
  /** Bitfield macro identifier (for example `EN`, `CLK_DIV`). */
  readonly name: string
  /** Most significant bit index (inclusive, zero-based). */
  readonly msb: number
  /** Least significant bit index (inclusive, zero-based). */
  readonly lsb: number
  /** Width in bits (`msb - lsb + 1`). */
  readonly width: number
  /** Access mode from the datasheet (`RW`, `RO`, `WO`, `W1C`, etc.). */
  readonly access: string
  /** Optional reset value of this bitfield. */
  readonly resetValue?: number | undefined
  /** Bitfield functional description. */
  readonly description: string
  /** Source page locator for evidence recording. */
  readonly evidence: EvidenceLocator
}

/** One extracted memory-mapped register and its validated bitfields. */
export interface RegisterDefinition {
  /** Register identifier (for example `CTRL`, `STATUS`, `SPI_CR1`). */
  readonly name: string
  /** Byte offset relative to the peripheral base address. */
  readonly offset: number
  /** Register width in bits (typically 8, 16, or 32). */
  readonly widthBits: number
  /** Optional full-register reset value. */
  readonly resetValue?: number | undefined
  /** Functional description of the register. */
  readonly description: string
  /** Non-overlapping bitfields sorted from lowest LSB to highest. */
  readonly fields: readonly RegisterBitfield[]
  /** Source page locator for evidence recording. */
  readonly evidence: EvidenceLocator
}

/** Complete validated specification extracted from a parsed component datasheet. */
export interface DatasheetSpec {
  /** Device part number or peripheral title. */
  readonly partNumber: string
  /** Workspace-relative or agent path to the parsed datasheet file. */
  readonly sourceFile: string
  /** Optional SHA-256 content hash of the source datasheet. */
  readonly contentHash?: string | undefined
  /** Optional peripheral MMIO base address. */
  readonly baseAddress?: number | undefined
  /** Extracted device pinout entries. */
  readonly pinout: readonly PinoutEntry[]
  /** Extracted absolute maximum and recommended operating ratings. */
  readonly ratings: readonly ElectricalRating[]
  /** Extracted timing table entries. */
  readonly timing: readonly TimingParameter[]
  /** Extracted register definitions and bitfield maps. */
  readonly registers: readonly RegisterDefinition[]
}
