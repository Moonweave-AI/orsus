/**
 * Waveform trace data types, FST adapter port, timing measurement results, and WaveDrom export types.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/waveform/types
 */

/** Supported waveform container formats. */
export type WaveformFormat = 'vcd' | 'spice-raw' | 'fst'

/** Supported VCD and timing timescale units. */
export type TimescaleUnit = 's' | 'ms' | 'us' | 'ns' | 'ps' | 'fs'

/** Edge direction matched by transition, setup/hold, delay, and frequency queries. */
export type EdgeKind = 'rising' | 'falling' | 'change'

/** Clock polarity used for setup and hold measurements. */
export type ClockEdge = 'rising' | 'falling'

/** Limits applied when parsing a waveform file. */
export interface WaveformParseLimits {
  /** Largest input buffer accepted, in bytes. */
  readonly maxWaveformBytes: number
  /** Most signal definitions accepted. */
  readonly maxWaveformSignals: number
  /** Most value-change samples accepted across all signals. */
  readonly maxWaveformEvents: number
}

/** One declared signal in a digital or analog waveform trace. */
export interface WaveformSignal {
  /** Format-native identifier (VCD symbol code or SPICE variable index). */
  readonly id: string
  /** Full hierarchical path (for example `tb.dut.clk` or `v(out)`). */
  readonly path: string
  /** Leaf signal name without enclosing scopes. */
  readonly name: string
  /** Enclosing scope names from outermost to innermost. */
  readonly scope: readonly string[]
  /** Bit width for digital signals, or 1 for scalar/analog signals. */
  readonly width: number
  /** Digital logic trace or analog real-valued trace. */
  readonly kind: 'digital' | 'analog'
  /** Format-native variable type (`wire`, `reg`, `logic`, `voltage`, `current`, etc.). */
  readonly varType: string
}

/** One recorded sample at a normalized timestamp in picoseconds. */
export interface WaveformSample {
  /** Timestamp normalized to picoseconds. */
  readonly timePs: number
  /** Canonical value string (`'0'`, `'1'`, `'x'`, `'z'`, binary vector, or numeric string). */
  readonly value: string
  /** Parsed real number when the signal is analog or real-valued. */
  readonly numericValue?: number | undefined
}

/** Parsed waveform trace normalized to picoseconds. */
export interface WaveformTrace {
  /** Container format that produced this trace. */
  readonly format: WaveformFormat
  /** Source path or label supplied by the caller. */
  readonly sourcePath: string
  /** Duration of one native time tick in picoseconds. */
  readonly timescalePs: number
  /** Native timescale unit. */
  readonly timeUnit: TimescaleUnit
  /** Earliest sample timestamp in picoseconds. */
  readonly startTimePs: number
  /** Latest sample timestamp in picoseconds. */
  readonly endTimePs: number
  /** Declared signals in file order. */
  readonly signals: readonly WaveformSignal[]
  /** Sample streams keyed by {@link WaveformSignal.path}, ordered by non-decreasing `timePs`. */
  readonly samples: ReadonlyMap<string, readonly WaveformSample[]>
}

/** Summary row returned by signal listing queries. */
export interface SignalDescriptor extends WaveformSignal {
  /** Number of recorded samples for this signal. */
  readonly sampleCount: number
}

/** Adapter port for decoding binary FST waveform files into a normalized {@link WaveformTrace}. */
export interface FstAdapterPort {
  /**
   * Decode raw FST bytes into a {@link WaveformTrace}.
   * @param sourcePath - path or identifier of the FST file.
   * @param bytes - raw binary contents.
   * @param limits - parser resource limits from validated configuration.
   * @returns parsed trace.
   */
  parseFst(sourcePath: string, bytes: Uint8Array, limits: WaveformParseLimits): Promise<WaveformTrace> | WaveformTrace
}

/** One detected transition on a signal. */
export interface WaveformTransition {
  /** Full hierarchical signal path. */
  readonly signal: string
  /** Timestamp of the transition in picoseconds. */
  readonly timePs: number
  /** Previous value before this transition, or `undefined` for the first recorded value. */
  readonly from: string | undefined
  /** New value at `timePs`. */
  readonly to: string
  /** Classified edge direction. */
  readonly edge: EdgeKind
}

/** Query options for finding transitions in a time window or around an assertion failure. */
export interface FindTransitionsOptions {
  /** Center timestamp in picoseconds; required unless `startTimePs`/`endTimePs` or `assertionSignal` is provided. */
  readonly centerTimePs?: number | undefined
  /** Half-window in picoseconds around `centerTimePs` or the assertion trigger timestamp. */
  readonly windowPs?: number | undefined
  /** Explicit window start in picoseconds. */
  readonly startTimePs?: number | undefined
  /** Explicit window end in picoseconds. */
  readonly endTimePs?: number | undefined
  /** Optional signal whose trigger value locates an assertion failure timestamp automatically. */
  readonly assertionSignal?: string | undefined
  /** Value of `assertionSignal` indicating assertion failure (defaults to `'1'`). */
  readonly assertionValue?: string | undefined
  /** Optional subset of signal paths to inspect; omitted inspects all signals. */
  readonly signals?: readonly string[] | undefined
  /** Optional analog crossing threshold used to classify rising/falling edges. */
  readonly threshold?: number | undefined
}

/** Resolved transition search result including the inspected window bounds. */
export interface TransitionWindowResult {
  /** Start of the inspected window in picoseconds. */
  readonly startTimePs: number
  /** End of the inspected window in picoseconds. */
  readonly endTimePs: number
  /** Timestamp where `assertionSignal` first matched `assertionValue`, if used. */
  readonly triggerTimePs?: number | undefined
  /** Transitions inside `[startTimePs, endTimePs]`, ordered by timestamp. */
  readonly transitions: readonly WaveformTransition[]
}

/** Input options for setup and hold margin measurement relative to clock edges. */
export interface SetupHoldOptions {
  /** Hierarchical path of the clock signal. */
  readonly clockSignal: string
  /** Hierarchical path of the data signal. */
  readonly dataSignal: string
  /** Active clock edge polarity. */
  readonly clockEdge: ClockEdge
  /** Minimum required setup time before the active clock edge, in picoseconds. */
  readonly requiredSetupPs: number
  /** Minimum required hold time after the active clock edge, in picoseconds. */
  readonly requiredHoldPs: number
  /** Optional window start in picoseconds. */
  readonly startTimePs?: number | undefined
  /** Optional window end in picoseconds. */
  readonly endTimePs?: number | undefined
  /** Optional analog voltage threshold for non-digital traces. */
  readonly threshold?: number | undefined
  /** When false, a data change at the exact clock timestamp counts as a 0 ps setup/hold violation (defaults to true for RTL). */
  readonly ignoreSimultaneousAtClockEdge?: boolean | undefined
}

/** Setup and hold evaluation at one active clock edge. */
export interface SetupHoldCheck {
  /** Active clock edge timestamp in picoseconds. */
  readonly clockTimePs: number
  /** Last data transition strictly before the clock edge, or `undefined` if none occurred. */
  readonly lastDataChangeBeforePs: number | undefined
  /** Earliest data transition after the clock edge, or `undefined` if none occurred. */
  readonly nextDataChangeAfterPs: number | undefined
  /** Observed setup time in picoseconds (`clockTimePs - lastDataChangeBeforePs`), if measurable. */
  readonly observedSetupPs: number | undefined
  /** Observed hold time in picoseconds (`nextDataChangeAfterPs - clockTimePs`), if measurable. */
  readonly observedHoldPs: number | undefined
  /** Setup margin in picoseconds (`observedSetupPs - requiredSetupPs`); negative indicates a violation. */
  readonly setupMarginPs: number | undefined
  /** Hold margin in picoseconds (`observedHoldPs - requiredHoldPs`); negative indicates a violation. */
  readonly holdMarginPs: number | undefined
  /** True when `setupMarginPs < 0`. */
  readonly setupViolated: boolean
  /** True when `holdMarginPs < 0`. */
  readonly holdViolated: boolean
}

/** Aggregate setup and hold report across all matching clock edges. */
export interface SetupHoldMeasurement {
  /** Inspected clock signal path. */
  readonly clockSignal: string
  /** Inspected data signal path. */
  readonly dataSignal: string
  /** Active clock edge polarity. */
  readonly clockEdge: ClockEdge
  /** Required setup time in picoseconds. */
  readonly requiredSetupPs: number
  /** Required hold time in picoseconds. */
  readonly requiredHoldPs: number
  /** Per-clock-edge checks. */
  readonly checks: readonly SetupHoldCheck[]
  /** Subset of checks where either setup or hold was violated. */
  readonly violations: readonly SetupHoldCheck[]
  /** Smallest observed setup margin in picoseconds, or `undefined` if no setup transition preceded a clock edge. */
  readonly worstSetupMarginPs: number | undefined
  /** Smallest observed hold margin in picoseconds, or `undefined` if no hold transition followed a clock edge. */
  readonly worstHoldMarginPs: number | undefined
  /** True when no setup or hold violation occurred. */
  readonly passed: boolean
}

/** Options for measuring propagation delay from a source signal to a destination signal. */
export interface PropagationDelayOptions {
  /** Source signal path. */
  readonly fromSignal: string
  /** Destination signal path. */
  readonly toSignal: string
  /** Edge matched on `fromSignal`. */
  readonly fromEdge?: EdgeKind | undefined
  /** Edge matched on `toSignal`. */
  readonly toEdge?: EdgeKind | undefined
  /** Optional upper bound in picoseconds for pairing a destination edge with a source edge. */
  readonly maxDelayPs?: number | undefined
  /** Optional analog threshold for classifying rising/falling edges. */
  readonly threshold?: number | undefined
}

/** One paired propagation delay observation. */
export interface PropagationDelaySample {
  /** Source edge timestamp in picoseconds. */
  readonly fromTimePs: number
  /** Destination edge timestamp in picoseconds. */
  readonly toTimePs: number
  /** Measured delay (`toTimePs - fromTimePs`) in picoseconds. */
  readonly delayPs: number
}

/** Aggregate propagation delay summary. */
export interface PropagationDelayResult {
  /** Source signal path. */
  readonly fromSignal: string
  /** Destination signal path. */
  readonly toSignal: string
  /** Matched edge on `fromSignal`. */
  readonly fromEdge: EdgeKind
  /** Matched edge on `toSignal`. */
  readonly toEdge: EdgeKind
  /** All paired delay samples. */
  readonly delays: readonly PropagationDelaySample[]
  /** Minimum delay in picoseconds. */
  readonly minDelayPs: number | undefined
  /** Maximum delay in picoseconds. */
  readonly maxDelayPs: number | undefined
  /** Arithmetic mean delay in picoseconds. */
  readonly avgDelayPs: number | undefined
}

/** Options for measuring signal period and frequency. */
export interface FrequencyOptions {
  /** Signal path to measure. */
  readonly signal: string
  /** Active edge used for period measurement (defaults to `'rising'`). */
  readonly edge?: ClockEdge | undefined
  /** Optional window start in picoseconds. */
  readonly startTimePs?: number | undefined
  /** Optional window end in picoseconds. */
  readonly endTimePs?: number | undefined
  /** Optional analog crossing threshold. */
  readonly threshold?: number | undefined
}

/** Period and frequency measurement summary. */
export interface FrequencyMeasurement {
  /** Measured signal path. */
  readonly signal: string
  /** Edge polarity used for periods. */
  readonly edge: ClockEdge
  /** Number of matching edges observed. */
  readonly edgeCount: number
  /** Number of consecutive full periods measured (`max(0, edgeCount - 1)`). */
  readonly periodCount: number
  /** Minimum period in picoseconds. */
  readonly minPeriodPs: number | undefined
  /** Maximum period in picoseconds. */
  readonly maxPeriodPs: number | undefined
  /** Mean period in picoseconds. */
  readonly avgPeriodPs: number | undefined
  /** Mean frequency in Hertz (`1e12 / avgPeriodPs`). */
  readonly frequencyHz: number | undefined
}

/** Options for exporting a WaveDrom JSON diagram compatible with `ctx.render` (`kind: 'wavedrom'`). */
export interface WaveDromExportOptions {
  /** Ordered signal paths to include. */
  readonly signals: readonly string[]
  /** Window start in picoseconds (defaults to trace start). */
  readonly startTimePs?: number | undefined
  /** Window end in picoseconds (defaults to trace end). */
  readonly endTimePs?: number | undefined
  /** Number of uniform sampling slots (defaults to config `defaultWaveDromSamples`). */
  readonly samples?: number | undefined
  /** Optional title placed in WaveDrom `head.text`. */
  readonly title?: string | undefined
}

/** One row inside a WaveDrom `signal` array. */
export interface WaveDromSignalRow {
  /** Signal label shown on the left axis. */
  readonly name: string
  /** WaveDrom wave string (`0`, `1`, `x`, `z`, `.`, `=`). */
  readonly wave: string
  /** Data labels corresponding to `=` entries in `wave` for multi-bit or analog signals. */
  readonly data?: readonly string[] | undefined
}

/** WaveDrom JSON specification consumable directly by `ctx.render` (`kind: 'wavedrom'`). */
export interface WaveDromSpec {
  /** Signal rows rendered top-to-bottom. */
  readonly signal: readonly WaveDromSignalRow[]
  /** Optional header block. */
  readonly head?: { readonly text: string } | undefined
  /** Optional footer block noting the time span. */
  readonly foot?: { readonly text: string } | undefined
}
