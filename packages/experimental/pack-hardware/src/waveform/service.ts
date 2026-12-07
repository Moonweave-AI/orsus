/**
 * Waveform service: opens VCD, SPICE raw, and FST (via {@link FstAdapterPort}) files, retains open
 * handles in memory, and exposes signal listing, transition search, setup/hold checks, delay,
 * frequency, and WaveDrom export operations.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/waveform/service
 */

import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import type { ResolvedConfig } from '../config.ts'
import { PackHardwareError } from '../errors.ts'
import {
  exportWaveDrom,
  findTransitions,
  listSignals,
  measureFrequency,
  measurePropagationDelay,
  measureSetupHold,
} from './analysis.ts'
import { parseSpiceRaw } from './spice.ts'
import type {
  FindTransitionsOptions,
  FrequencyMeasurement,
  FrequencyOptions,
  FstAdapterPort,
  PropagationDelayOptions,
  PropagationDelayResult,
  SetupHoldMeasurement,
  SetupHoldOptions,
  SignalDescriptor,
  TransitionWindowResult,
  WaveDromExportOptions,
  WaveDromSpec,
  WaveformFormat,
  WaveformParseLimits,
  WaveformTrace,
} from './types.ts'
import { parseVcd } from './vcd.ts'

/** Metadata summary returned when a waveform trace is opened. */
export interface OpenWaveformSummary {
  /** Session handle identifier passed to subsequent waveform queries. */
  readonly handle: string
  /** Detected waveform format. */
  readonly format: WaveformFormat
  /** Source file path or label. */
  readonly sourcePath: string
  /** Earliest timestamp in picoseconds. */
  readonly startTimePs: number
  /** Latest timestamp in picoseconds. */
  readonly endTimePs: number
  /** Number of declared signals. */
  readonly signalCount: number
}

/** Public waveform inspection service. */
export interface WaveformService {
  /**
   * Register an external binary FST decoder port.
   * @param adapter - FST decoder implementation.
   * @returns a disposer that removes the registered adapter if it is still active.
   */
  registerFstAdapter(adapter: FstAdapterPort): () => void
  /**
   * Open and parse a waveform file from disk.
   * @param filePath - path to a `.vcd`, `.raw`, or `.fst` file.
   * @param format - optional explicit format override; omitted auto-detects from extension and header.
   * @returns handle and trace summary.
   */
  openFile(filePath: string, format?: WaveformFormat): Promise<OpenWaveformSummary>
  /**
   * Parse an in-memory waveform payload and assign a handle.
   * @param sourcePath - label or virtual path for the trace.
   * @param data - raw bytes or UTF-8 text.
   * @param format - optional explicit format override.
   * @returns handle and trace summary.
   */
  openBuffer(sourcePath: string, data: string | Uint8Array, format?: WaveformFormat): Promise<OpenWaveformSummary>
  /**
   * Retrieve the parsed {@link WaveformTrace} for an open handle.
   * @param handle - handle returned by {@link openFile} or {@link openBuffer}.
   * @returns the parsed trace.
   */
  getTrace(handle: string): WaveformTrace
  /**
   * Close an open handle and release its in-memory trace.
   * @param handle - handle identifier.
   * @returns true if a trace existed and was removed.
   */
  close(handle: string): boolean
  /**
   * Release all open waveform traces.
   */
  dispose(): void
  /**
   * List declared signals for an open waveform handle.
   * @param handle - open waveform handle.
   * @param filter - optional case-insensitive substring filter.
   * @returns signal descriptors with widths, scopes, and sample counts.
   */
  listSignals(handle: string, filter?: string): readonly SignalDescriptor[]
  /**
   * Find transitions in a time window or centered around a timestamp or assertion failure.
   * @param handle - open waveform handle.
   * @param options - transition query options.
   * @returns window bounds and matching transitions.
   */
  findTransitions(handle: string, options: FindTransitionsOptions): TransitionWindowResult
  /**
   * Measure setup and hold margins against active clock edges.
   * @param handle - open waveform handle.
   * @param options - setup/hold specification.
   * @returns per-edge checks, violations, and worst margins.
   */
  measureSetupHold(handle: string, options: SetupHoldOptions): SetupHoldMeasurement
  /**
   * Measure propagation delays between two signals.
   * @param handle - open waveform handle.
   * @param options - source/destination signal and edge filters.
   * @returns paired delay samples and summary statistics.
   */
  measurePropagationDelay(handle: string, options: PropagationDelayOptions): PropagationDelayResult
  /**
   * Measure period statistics and frequency of a signal.
   * @param handle - open waveform handle.
   * @param options - signal path and edge polarity.
   * @returns period statistics and frequency in Hz.
   */
  measureFrequency(handle: string, options: FrequencyOptions): FrequencyMeasurement
  /**
   * Export a WaveDrom JSON diagram compatible with `ctx.render` (`kind: 'wavedrom'`).
   * @param handle - open waveform handle.
   * @param options - signals, window, and sample count.
   * @returns WaveDrom JSON object.
   */
  exportWaveDrom(handle: string, options: WaveDromExportOptions): WaveDromSpec
}

/**
 * Detect whether raw bytes represent a VCD, SPICE raw, or FST waveform container.
 * @param sourcePath - filename or path used for extension hints.
 * @param bytes - raw file bytes.
 * @returns detected {@link WaveformFormat}.
 * @throws PackHardwareError `WAVEFORM_INVALID_FORMAT` when format cannot be determined.
 */
export function detectWaveformFormat(sourcePath: string, bytes: Uint8Array): WaveformFormat {
  const ext = extname(sourcePath).toLowerCase()
  if (ext === '.fst') return 'fst'
  // FST files start with block-type byte 0x00 (FST_BL_HDR) followed by big-endian 64-bit length or gzip/lz4 header.
  if (bytes.length >= 12 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x00 && bytes[3] === 0x00) {
    return 'fst'
  }
  const head = new TextDecoder('utf8').decode(bytes.subarray(0, Math.min(bytes.byteLength, 2048)))
  if (ext === '.vcd' || head.includes('$enddefinitions') || head.includes('$timescale') || head.includes('$scope') || head.includes('$var')) {
    return 'vcd'
  }
  if (ext === '.raw' || (/^Title:/mu.test(head) && /^Variables:/mu.test(head)) || /^No\.\s+Variables:/mu.test(head)) {
    return 'spice-raw'
  }
  throw new PackHardwareError(`Unable to detect waveform format for "${sourcePath}"; expected VCD, SPICE raw, or FST`, 'WAVEFORM_INVALID_FORMAT')
}

/** Stateful waveform service backed by validated pack configuration. */
export class WaveformServiceImpl implements WaveformService {
  private readonly traces = new Map<string, WaveformTrace>()
  private fstAdapter: FstAdapterPort | undefined
  private nextId = 1
  private readonly settings: ResolvedConfig

  /**
   * Create a waveform service over resolved pack configuration.
   * @param settings - validated pack configuration.
   */
  constructor(settings: ResolvedConfig) {
    this.settings = settings
  }

  private limits(): WaveformParseLimits {
    return {
      maxWaveformBytes: this.settings.maxWaveformBytes,
      maxWaveformSignals: this.settings.maxWaveformSignals,
      maxWaveformEvents: this.settings.maxWaveformEvents,
    }
  }

  registerFstAdapter(adapter: FstAdapterPort): () => void {
    this.fstAdapter = adapter
    return () => {
      if (this.fstAdapter === adapter) this.fstAdapter = undefined
    }
  }

  async openFile(filePath: string, format?: WaveformFormat): Promise<OpenWaveformSummary> {
    let bytes: Buffer
    try {
      bytes = await readFile(filePath)
    } catch (error: unknown) {
      throw new PackHardwareError(`Waveform file cannot be read: "${filePath}"`, 'WAVEFORM_INVALID_FORMAT', { cause: error })
    }
    return this.openBuffer(filePath, bytes, format)
  }

  async openBuffer(sourcePath: string, data: string | Uint8Array, format?: WaveformFormat): Promise<OpenWaveformSummary> {
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
    if (bytes.byteLength > this.settings.maxWaveformBytes) {
      throw new PackHardwareError(
        `Waveform payload (${bytes.byteLength} bytes) exceeds maxWaveformBytes (${this.settings.maxWaveformBytes})`,
        'WAVEFORM_LIMIT_EXCEEDED',
      )
    }
    const resolvedFormat = format ?? detectWaveformFormat(sourcePath, bytes)
    const limits = this.limits()
    let trace: WaveformTrace
    if (resolvedFormat === 'vcd') {
      const text = typeof data === 'string' ? data : new TextDecoder('utf8').decode(bytes)
      trace = parseVcd(text, sourcePath, limits)
    } else if (resolvedFormat === 'spice-raw') {
      trace = parseSpiceRaw(bytes, sourcePath, limits)
    } else {
      if (this.fstAdapter === undefined) {
        throw new PackHardwareError(
          `FST binary trace "${sourcePath}" requires a registered FstAdapterPort or conversion via fst2vcd.`,
          'WAVEFORM_UNSUPPORTED_FORMAT',
        )
      }
      trace = await this.fstAdapter.parseFst(sourcePath, bytes, limits)
    }
    const handle = `wf-${String(this.nextId)}`
    this.nextId += 1
    this.traces.set(handle, trace)
    return {
      handle,
      format: trace.format,
      sourcePath: trace.sourcePath,
      startTimePs: trace.startTimePs,
      endTimePs: trace.endTimePs,
      signalCount: trace.signals.length,
    }
  }

  getTrace(handle: string): WaveformTrace {
    const trace = this.traces.get(handle)
    if (trace === undefined) {
      throw new PackHardwareError(`Waveform handle not found: "${handle}"`, 'WAVEFORM_INVALID_FORMAT')
    }
    return trace
  }

  close(handle: string): boolean {
    return this.traces.delete(handle)
  }

  dispose(): void {
    this.traces.clear()
  }

  listSignals(handle: string, filter?: string): readonly SignalDescriptor[] {
    return listSignals(this.getTrace(handle), filter)
  }

  findTransitions(handle: string, options: FindTransitionsOptions): TransitionWindowResult {
    return findTransitions(this.getTrace(handle), options, this.settings)
  }

  measureSetupHold(handle: string, options: SetupHoldOptions): SetupHoldMeasurement {
    return measureSetupHold(this.getTrace(handle), options)
  }

  measurePropagationDelay(handle: string, options: PropagationDelayOptions): PropagationDelayResult {
    return measurePropagationDelay(this.getTrace(handle), options)
  }

  measureFrequency(handle: string, options: FrequencyOptions): FrequencyMeasurement {
    return measureFrequency(this.getTrace(handle), options)
  }

  exportWaveDrom(handle: string, options: WaveDromExportOptions): WaveDromSpec {
    return exportWaveDrom(this.getTrace(handle), options, this.settings)
  }
}
