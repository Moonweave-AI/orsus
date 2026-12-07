/**
 * Hardware domain pack (circuits, EDA, embedded): provides `ctx.hardwarePack` with a VCD/SPICE/FST
 * waveform inspection service, KiCad ERC/DRC/Gerber/BOM validators, an evidence-linked datasheet
 * extractor and C register header generator, role/duty templates, bundled Agent Skills, and an
 * `autonomy` safety classifier that keeps virtual targets routine while gating physical flashing as
 * `hardware-flash`.
 * @module @moonweaveai/cantilune-experimental-pack-hardware
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-evidence'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-tools'
import { Config, resolveConfig, type ResolvedConfig } from './config.ts'
import { generateRegisterHeader, type RegisterHeaderOptions } from './datasheet/header.ts'
import { parseDatasheetMarkdown, recordDatasheetEvidence } from './datasheet/parse.ts'
import type { DatasheetSpec } from './datasheet/types.ts'
import { validateBomCsv, validateGerberSet } from './kicad/fab.ts'
import { parseKicadDrcReport, parseKicadErcReport } from './kicad/report.ts'
import type { BomValidationResult, GerberValidationResult, KicadReportSummary } from './kicad/types.ts'
import { classifyHardwareCall, evaluateHardwareCallSafety, type HardwareSafetyDecision } from './safety.ts'
import { loadHardwarePackSkills } from './skills.ts'
import { createHardwareTools } from './tools.ts'
import {
  HARDWARE_DUTY_TEMPLATES,
  HARDWARE_ROLE_TEMPLATES,
  type HardwareDutyTemplateDescriptor,
  type HardwareRoleTemplateDescriptor,
} from './templates.ts'
import { WaveformServiceImpl, type WaveformService } from './waveform/service.ts'

export * from './config.ts'
export * from './errors.ts'
export * from './safety.ts'
export * from './skills.ts'
export * from './templates.ts'
export * from './tools.ts'
export * from './waveform/types.ts'
export * from './waveform/vcd.ts'
export * from './waveform/spice.ts'
export * from './waveform/analysis.ts'
export * from './waveform/service.ts'
export * from './kicad/types.ts'
export * from './kicad/report.ts'
export * from './kicad/fab.ts'
export * from './datasheet/types.ts'
export * from './datasheet/parse.ts'
export * from './datasheet/header.ts'

/** Service provided on `ctx.hardwarePack` when the hardware pack plugin is mounted. */
export interface HardwarePackService {
  /** Validated configuration in force. */
  readonly settings: ResolvedConfig
  /** Waveform parser and timing analysis service for VCD, SPICE raw, and FST traces. */
  readonly waveform: WaveformService
  /** Role templates shipped by the hardware pack. */
  readonly roleTemplates: readonly HardwareRoleTemplateDescriptor[]
  /** Standing duty templates shipped by the hardware pack. */
  readonly dutyTemplates: readonly HardwareDutyTemplateDescriptor[]
  /**
   * Parse a KiCad CLI ERC JSON report using configured size limits.
   * @param jsonText - raw JSON output from `kicad-cli sch erc --format json`.
   * @returns structured ERC findings with millimeter coordinates.
   */
  parseErc(jsonText: string): KicadReportSummary
  /**
   * Parse a KiCad CLI DRC JSON report using configured size limits.
   * @param jsonText - raw JSON output from `kicad-cli pcb drc --format json`.
   * @returns structured DRC findings with millimeter coordinates.
   */
  parseDrc(jsonText: string): KicadReportSummary
  /**
   * Validate a Gerber and drill output file list against configured required layers.
   * @param files - list of Gerber/drill filenames.
   * @param requiredLayers - optional override for configured `requiredGerberLayers`.
   * @returns Gerber layer completeness result.
   */
  validateGerbers(files: readonly string[], requiredLayers?: readonly string[]): GerberValidationResult
  /**
   * Validate a KiCad CSV BOM using configured size limits.
   * @param csvText - raw CSV text.
   * @returns BOM consistency report.
   */
  validateBom(csvText: string): BomValidationResult
  /**
   * Parse S2-10 datasheet Markdown into a validated {@link DatasheetSpec} with page evidence locators.
   * @param markdown - parsed datasheet Markdown.
   * @param sourceFile - workspace-relative or agent path of the datasheet.
   * @param contentHash - optional SHA-256 content hash.
   * @returns extracted specification.
   */
  parseDatasheet(markdown: string, sourceFile: string, contentHash?: string): DatasheetSpec
  /**
   * Generate a C register header from an extracted {@link DatasheetSpec} using configured guard prefix.
   * @param spec - extracted datasheet specification.
   * @param options - optional overrides for prefix or include guard.
   * @returns C header text.
   */
  generateRegisterHeader(spec: DatasheetSpec, options?: Partial<RegisterHeaderOptions>): string
  /**
   * Classify a tool call as physical `hardware-flash`, routine virtual simulation, read-only analysis, or unclassified.
   * @param toolName - registered tool name.
   * @param input - tool call arguments.
   * @returns detailed safety decision.
   */
  classifyCall(toolName: string, input: unknown): HardwareSafetyDecision
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Hardware pack service: waveforms, KiCad ERC/DRC/Gerber/BOM, datasheet extraction, templates, and flash safety. */
    hardwarePack: HardwarePackService
  }
}

/** Pack name, the part of the package name after `pack-`. */
export const packName = 'hardware'

/** Cordis plugin name. */
export const name = 'pack-hardware'

/** Required Host services; optional integrations (`autonomy`, `skills`, `evidence`) attach via `ctx.inject`. */
export const inject: string[] = []

/**
 * Construct a standalone {@link HardwarePackService} over validated configuration.
 * @param settings - resolved hardware pack configuration.
 * @returns hardware pack service instance.
 */
export function createHardwarePackService(settings: ResolvedConfig): HardwarePackService {
  const waveform = new WaveformServiceImpl(settings)
  return {
    settings,
    waveform,
    roleTemplates: HARDWARE_ROLE_TEMPLATES,
    dutyTemplates: HARDWARE_DUTY_TEMPLATES,
    parseErc: jsonText => parseKicadErcReport(jsonText, settings.maxReportBytes),
    parseDrc: jsonText => parseKicadDrcReport(jsonText, settings.maxReportBytes),
    validateGerbers: (files, requiredLayers) => validateGerberSet(files, requiredLayers ?? settings.requiredGerberLayers),
    validateBom: csvText => validateBomCsv(csvText, settings.maxReportBytes),
    parseDatasheet: (markdown, sourceFile, contentHash) => parseDatasheetMarkdown(markdown, {
      sourceFile,
      contentHash,
      maxReportBytes: settings.maxReportBytes,
    }),
    generateRegisterHeader: (spec, options) => generateRegisterHeader(spec, {
      guardPrefix: options?.guardPrefix ?? settings.registerHeaderGuardPrefix,
      ...(options?.macroPrefix === undefined ? {} : { macroPrefix: options.macroPrefix }),
    }),
    classifyCall: (toolName, input) => evaluateHardwareCallSafety({ toolName, input }, settings),
  }
}

/**
 * Mount `ctx.hardwarePack`, register the `hardware-flash` vs virtual-routine classifier when `ctx.autonomy`
 * is mounted, and register the bundled Agent Skills when `ctx.skills` is mounted.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @throws PackHardwareError `PACK_HARDWARE_CONFIG` when configuration is invalid before anything registers.
 */
export function apply(ctx: Context, config: Config): void {
  const settings = resolveConfig(config)
  const service = createHardwarePackService(settings)
  ctx.effect(function* () {
    yield ctx.provide('hardwarePack', service)
    yield () => { service.waveform.dispose() }
  }, 'pack-hardware.service')

  ctx.inject(['autonomy'], (scope) => {
    scope.effect(
      () => scope.autonomy.registerClassifier(call => classifyHardwareCall(call, settings)),
      'pack-hardware.classifier',
    )
  })

  ctx.inject(['skills'], (scope) => {
    for (const skill of loadHardwarePackSkills(import.meta.url)) {
      scope.effect(() => scope.skills.register(skill), `pack-hardware.skill.${skill.name}`)
    }
  })

  ctx.inject(['tools'], (scope) => {
    const tools = createHardwareTools(service)
    scope.effect(function* () {
      for (const tool of tools) {
        yield scope.tools.register(tool)
        yield scope.tools.attestEffect(tool, { plugin: '@moonweaveai/cantilune-experimental-pack-hardware', effect: 'read' })
      }
    }, 'pack-hardware.tools')
  })

  // Keep reference so tree-shaking and consumers see the evidence helper alongside ctx.hardwarePack.
  void recordDatasheetEvidence
}
