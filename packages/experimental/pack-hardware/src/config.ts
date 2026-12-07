/**
 * Validated configuration for the hardware domain pack: waveform parser limits, WaveDrom defaults,
 * KiCad fabrication layer rules, datasheet header prefix, and virtual-vs-physical flash safety patterns.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/config
 */

import z from '@moonweaveai/schemastery'
import { PackHardwareError } from './errors.ts'

/** Deployment configuration as written in `cordis.yml`; every field has a default. */
export interface Config {
  /** Largest waveform file accepted in bytes. */
  maxWaveformBytes: number
  /** Most signal definitions accepted in one waveform file. */
  maxWaveformSignals: number
  /** Most value-change samples accepted in one waveform file. */
  maxWaveformEvents: number
  /** Default half-window in picoseconds used by transition queries when omitted. */
  defaultWindowPs: number
  /** Default sample count used when exporting WaveDrom specs. */
  defaultWaveDromSamples: number
  /** Maximum sample count permitted in one WaveDrom export. */
  maxWaveDromSamples: number
  /** Maximum signal rows permitted in one WaveDrom export. */
  maxWaveDromSignals: number
  /** Largest KiCad report, BOM, or datasheet document accepted in bytes. */
  maxReportBytes: number
  /** Gerber and drill layer names required for fabrication completeness checks. */
  requiredGerberLayers: string[]
  /** Tool-name regular expression sources classified as `hardware-flash`. */
  flashToolPatterns: string[]
  /** Shell command regular expression sources that flash physical hardware over USB, serial, or JTAG. */
  flashCommandPatterns: string[]
  /** Shell command regular expression sources for virtual simulation, synthesis, and EDA targets. */
  virtualCommandPatterns: string[]
  /** Tool names that execute shell commands inspected by the safety classifier. */
  shellToolNames: string[]
  /** Argument keys on shell tools that carry command text. */
  commandArguments: string[]
  /** Include-guard and macro prefix prepended to generated C register headers. */
  registerHeaderGuardPrefix: string
}

/** Config input as written in `cordis.yml`: every field may be omitted. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxWaveformBytes: z.number().step(1).default(16_777_216),
  maxWaveformSignals: z.number().step(1).default(4096),
  maxWaveformEvents: z.number().step(1).default(500_000),
  defaultWindowPs: z.number().step(1).default(10_000),
  defaultWaveDromSamples: z.number().step(1).default(16),
  maxWaveDromSamples: z.number().step(1).default(128),
  maxWaveDromSignals: z.number().step(1).default(32),
  maxReportBytes: z.number().step(1).default(8_388_608),
  requiredGerberLayers: z.array(z.string()).default([
    'F.Cu', 'B.Cu', 'F.Mask', 'B.Mask', 'F.SilkS', 'Edge.Cuts', 'Drill',
  ]),
  flashToolPatterns: z.array(z.string()).default([
    '^hardware_flash$',
    '(^|[_.:-])flash$',
    '(^|[_.:-])program_device$',
  ]),
  flashCommandPatterns: z.array(z.string()).default([
    '\\bopenocd\\b',
    '\\besptool(\\.py)?\\b',
    '\\bdfu-util\\b',
    '\\bstm32flash\\b',
    '\\bnrfjprog\\b',
    '\\bpyocd\\b',
    '\\bst-flash\\b',
    '\\bavrdude\\b',
    '\\bbossac\\b',
    '\\bpicotool\\b',
    '\\bprobe-rs\\s+(download|run|flash)\\b',
    '\\bwest\\s+flash\\b',
    '\\b(pio|platformio)\\s+run\\b[^;&|\\n]*(-t|--target)\\s+upload\\b',
    '\\bjlinkexe\\b',
    '\\bhardware_flash\\b',
  ]),
  virtualCommandPatterns: z.array(z.string()).default([
    '\\bqemu-system-[a-z0-9_]+\\b',
    '\\brenode\\b',
    '\\bverilator\\b',
    '\\biverilog\\b',
    '\\bvvp\\b',
    '\\byosys\\b',
    '\\bngspice\\b',
    '\\bxyce\\b',
    '\\bkicad-cli\\b',
    '\\bwest\\s+build\\b',
    '\\b(pio|platformio)\\s+(run|test|check)\\b',
  ]),
  shellToolNames: z.array(z.string()).default(['bash', 'shell', 'terminal_exec', 'run_command']),
  commandArguments: z.array(z.string()).default(['command', 'cmd', 'script']),
  registerHeaderGuardPrefix: z.string().default('DSH_HW_'),
})

/** Configuration after load-time validation, with compiled regular expressions. */
export interface ResolvedConfig extends Config {
  /** Compiled {@link Config.flashToolPatterns}. */
  readonly flashTools: readonly RegExp[]
  /** Compiled {@link Config.flashCommandPatterns}. */
  readonly flashCommands: readonly RegExp[]
  /** Compiled {@link Config.virtualCommandPatterns}. */
  readonly virtualCommands: readonly RegExp[]
  /** Lowercased set of {@link Config.shellToolNames}. */
  readonly shellTools: ReadonlySet<string>
}

const KNOWN_KEYS: ReadonlySet<string> = new Set([
  'maxWaveformBytes',
  'maxWaveformSignals',
  'maxWaveformEvents',
  'defaultWindowPs',
  'defaultWaveDromSamples',
  'maxWaveDromSamples',
  'maxWaveDromSignals',
  'maxReportBytes',
  'requiredGerberLayers',
  'flashToolPatterns',
  'flashCommandPatterns',
  'virtualCommandPatterns',
  'shellToolNames',
  'commandArguments',
  'registerHeaderGuardPrefix',
])

function fail(key: string, rule: string): never {
  throw new PackHardwareError(`pack-hardware: ${key} ${rule}`, 'PACK_HARDWARE_CONFIG')
}

function assertPositiveInt(key: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) fail(key, 'must be a positive integer')
}

function compilePattern(key: string, source: string): RegExp {
  if (source.trim() === '') fail(key, 'must not contain an empty pattern')
  try {
    return new RegExp(source, 'iu')
  } catch (error: unknown) {
    throw new PackHardwareError(`pack-hardware: ${key} entry is not a valid regular expression: ${source}`, 'PACK_HARDWARE_CONFIG', { cause: error })
  }
}

/**
 * Validate a hardware pack configuration and compile its safety-classifier regular expressions.
 * @param config - configuration with schema defaults applied.
 * @returns the validated configuration with compiled matchers.
 * @throws PackHardwareError `PACK_HARDWARE_CONFIG` when any field is unknown, out of range, empty, or holds an invalid pattern.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  for (const key of Object.keys(config)) {
    if (!KNOWN_KEYS.has(key)) fail(key, 'is not a recognized configuration key')
  }
  for (const key of [
    'maxWaveformBytes',
    'maxWaveformSignals',
    'maxWaveformEvents',
    'defaultWindowPs',
    'defaultWaveDromSamples',
    'maxWaveDromSamples',
    'maxWaveDromSignals',
    'maxReportBytes',
  ] as const) {
    assertPositiveInt(key, config[key])
  }
  if (config.defaultWaveDromSamples > config.maxWaveDromSamples) {
    fail('defaultWaveDromSamples', 'must not exceed maxWaveDromSamples')
  }
  if (config.requiredGerberLayers.length === 0 || config.requiredGerberLayers.some(layer => layer.trim() === '')) {
    fail('requiredGerberLayers', 'must list at least one non-empty layer name')
  }
  if (config.flashToolPatterns.length === 0) fail('flashToolPatterns', 'must list at least one pattern')
  if (config.flashCommandPatterns.length === 0) fail('flashCommandPatterns', 'must list at least one pattern')
  if (config.virtualCommandPatterns.length === 0) fail('virtualCommandPatterns', 'must list at least one pattern')
  if (config.shellToolNames.length === 0 || config.shellToolNames.some(name => name.trim() === '')) {
    fail('shellToolNames', 'must list at least one non-empty tool name')
  }
  if (config.commandArguments.length === 0 || config.commandArguments.some(arg => arg.trim() === '')) {
    fail('commandArguments', 'must list at least one non-empty argument key')
  }
  if (!/^[A-Z_][A-Z0-9_]*$/u.test(config.registerHeaderGuardPrefix)) {
    fail('registerHeaderGuardPrefix', 'must be a valid upper-case C identifier prefix')
  }
  return Object.assign({}, config, {
    requiredGerberLayers: config.requiredGerberLayers.map(layer => layer.trim()),
    flashTools: config.flashToolPatterns.map(source => compilePattern('flashToolPatterns', source)),
    flashCommands: config.flashCommandPatterns.map(source => compilePattern('flashCommandPatterns', source)),
    virtualCommands: config.virtualCommandPatterns.map(source => compilePattern('virtualCommandPatterns', source)),
    shellTools: new Set(config.shellToolNames.map(name => name.trim().toLowerCase())),
  })
}
