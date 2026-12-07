/**
 * C register header generator: turns a validated {@link DatasheetSpec} into a standalone C header
 * with include guards, base address, per-register byte offsets, reset constants, and bitfield
 * `_POS`, `_WIDTH`, `_MASK`, `_GET`, and `_SET` macros citing each source page.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/datasheet/header
 */

import { PackHardwareError } from '../errors.ts'
import type { DatasheetSpec } from './types.ts'

/** Options for {@link generateRegisterHeader}. */
export interface RegisterHeaderOptions {
  /** Include-guard prefix from validated pack configuration (for example `DSH_HW_`). */
  readonly guardPrefix: string
  /** Optional C macro prefix overriding the sanitized part number. */
  readonly macroPrefix?: string | undefined
}

function sanitizeIdentifier(raw: string): string {
  const upper = raw.trim().toUpperCase().replace(/[^A-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '')
  if (upper.length === 0) {
    throw new PackHardwareError(`Cannot derive a C identifier from "${raw}"`, 'DATASHEET_INVALID')
  }
  return /^[0-9]/u.test(upper) ? `DEV_${upper}` : upper
}

function formatHex(value: number, widthBits: number): string {
  const digits = Math.max(2, Math.ceil(widthBits / 4))
  return `0x${(value >>> 0).toString(16).toUpperCase().padStart(digits, '0')}U`
}

function computeBitmask(msb: number, lsb: number): number {
  const width = msb - lsb + 1
  if (width >= 32) return 0xFFFFFFFF
  return (((1 << width) - 1) << lsb) >>> 0
}

/**
 * Emit a standards-compliant C register header from an extracted {@link DatasheetSpec}.
 * Every register and bitfield macro includes its source document path and page citation.
 * @param spec - extracted datasheet specification containing at least one register definition.
 * @param options - include guard prefix and optional macro prefix override.
 * @returns C header text ending in a single newline.
 * @throws PackHardwareError `DATASHEET_INVALID` when the spec has no registers or yields an invalid C identifier.
 */
export function generateRegisterHeader(spec: DatasheetSpec, options: RegisterHeaderOptions): string {
  if (spec.registers.length === 0) {
    throw new PackHardwareError(`Datasheet "${spec.partNumber}" defines no registers to emit`, 'DATASHEET_INVALID')
  }
  const prefix = sanitizeIdentifier(options.macroPrefix ?? spec.partNumber)
  const guard = `${options.guardPrefix}${prefix}_REGS_H`
  const lines: string[] = [
    `/* Auto-generated register header for ${spec.partNumber} */`,
    `/* Source: ${spec.sourceFile} */`,
    `#ifndef ${guard}`,
    `#define ${guard}`,
    '',
    '#include <stdint.h>',
    '',
  ]

  if (spec.baseAddress !== undefined) {
    lines.push(`#define ${prefix}_BASE_ADDR ${formatHex(spec.baseAddress, 32)}`)
    lines.push('')
  }

  for (const reg of spec.registers) {
    const regMacro = `${prefix}_${sanitizeIdentifier(reg.name)}`
    lines.push(`/* Register ${reg.name}: ${reg.description || 'memory-mapped register'} (Source: ${reg.evidence.sourceFile}, Page ${reg.evidence.page}) */`)
    lines.push(`#define ${regMacro}_OFFSET ${formatHex(reg.offset, 16)}`)
    if (reg.resetValue !== undefined) {
      lines.push(`#define ${regMacro}_RESET ${formatHex(reg.resetValue, reg.widthBits)}`)
    }
    for (const field of reg.fields) {
      const fieldMacro = `${regMacro}_${sanitizeIdentifier(field.name)}`
      const mask = computeBitmask(field.msb, field.lsb)
      lines.push(`/*   [${field.msb}:${field.lsb}] ${field.access} - ${field.description || field.name} (Page ${field.evidence.page}) */`)
      lines.push(`#define ${fieldMacro}_POS (${field.lsb}U)`)
      lines.push(`#define ${fieldMacro}_WIDTH (${field.width}U)`)
      lines.push(`#define ${fieldMacro}_MASK ${formatHex(mask, reg.widthBits)}`)
      lines.push(`#define ${fieldMacro}_GET(reg) (((uint32_t)(reg) & ${fieldMacro}_MASK) >> ${fieldMacro}_POS)`)
      lines.push(`#define ${fieldMacro}_SET(val) ((((uint32_t)(val)) << ${fieldMacro}_POS) & ${fieldMacro}_MASK)`)
    }
    lines.push('')
  }

  lines.push(`#endif /* ${guard} */`)
  lines.push('')
  return lines.join('\n')
}
