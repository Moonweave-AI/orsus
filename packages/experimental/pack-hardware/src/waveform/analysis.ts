/**
 * Deterministic waveform timing and diagram analysis: signal listing, transition window search around
 * timestamps or assertion failures, setup and hold margin checks, propagation delay, frequency, and
 * WaveDrom JSON export compatible with `ctx.render`.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/waveform/analysis
 */

import { PackHardwareError } from '../errors.ts'
import type {
  EdgeKind,
  FindTransitionsOptions,
  FrequencyMeasurement,
  FrequencyOptions,
  PropagationDelayOptions,
  PropagationDelayResult,
  PropagationDelaySample,
  SetupHoldCheck,
  SetupHoldMeasurement,
  SetupHoldOptions,
  SignalDescriptor,
  TransitionWindowResult,
  WaveDromExportOptions,
  WaveDromSignalRow,
  WaveDromSpec,
  WaveformSample,
  WaveformSignal,
  WaveformTrace,
  WaveformTransition,
} from './types.ts'

/** Resolved WaveDrom and transition-window defaults from validated configuration. */
export interface WaveformAnalysisDefaults {
  /** Default half-window in picoseconds around a center time or assertion trigger. */
  readonly defaultWindowPs: number
  /** Default WaveDrom sample slot count. */
  readonly defaultWaveDromSamples: number
  /** Maximum permitted WaveDrom sample slot count. */
  readonly maxWaveDromSamples: number
  /** Maximum permitted signals in one WaveDrom export. */
  readonly maxWaveDromSignals: number
}

function requireSignal(trace: WaveformTrace, signalPath: string): {
  readonly signal: WaveformSignal
  readonly samples: readonly WaveformSample[]
} {
  const signal = trace.signals.find(candidate => candidate.path === signalPath)
  const samples = trace.samples.get(signalPath)
  if (signal === undefined || samples === undefined) {
    throw new PackHardwareError(`Waveform signal not found: "${signalPath}"`, 'WAVEFORM_SIGNAL_NOT_FOUND')
  }
  return { signal, samples }
}

function classifyEdge(
  signal: WaveformSignal,
  previous: WaveformSample | undefined,
  current: WaveformSample,
  threshold: number | undefined,
): EdgeKind | undefined {
  if (previous === undefined) return 'change'
  if (signal.kind === 'analog') {
    const prevVal = previous.numericValue ?? Number(previous.value)
    const currVal = current.numericValue ?? Number(current.value)
    if (!Number.isFinite(prevVal) || !Number.isFinite(currVal) || prevVal === currVal) return undefined
    if (threshold !== undefined) {
      if (prevVal < threshold && currVal >= threshold) return 'rising'
      if (prevVal >= threshold && currVal < threshold) return 'falling'
      return undefined
    }
    return currVal > prevVal ? 'rising' : 'falling'
  }
  if (previous.value === current.value) return undefined
  if (signal.width === 1) {
    if (previous.value === '0' && current.value === '1') return 'rising'
    if (previous.value === '1' && current.value === '0') return 'falling'
  }
  return 'change'
}

function extractSignalTransitions(
  signal: WaveformSignal,
  samples: readonly WaveformSample[],
  threshold: number | undefined,
): WaveformTransition[] {
  const result: WaveformTransition[] = []
  let previous: WaveformSample | undefined
  for (const sample of samples) {
    const edge = classifyEdge(signal, previous, sample, threshold)
    if (edge !== undefined) {
      result.push({
        signal: signal.path,
        timePs: sample.timePs,
        from: previous?.value,
        to: sample.value,
        edge,
      })
    }
    previous = sample
  }
  return result
}

function matchesEdge(actual: EdgeKind, expected: EdgeKind): boolean {
  return expected === 'change' || actual === expected
}

/**
 * List declared signals in a waveform trace, optionally filtered by a case-insensitive substring or prefix.
 * @param trace - parsed waveform trace.
 * @param filter - optional substring matched against signal paths.
 * @returns matching signal descriptors with sample counts.
 */
export function listSignals(trace: WaveformTrace, filter?: string): readonly SignalDescriptor[] {
  const needle = filter?.trim().toLowerCase() ?? ''
  return trace.signals
    .filter(signal => needle.length === 0 || signal.path.toLowerCase().includes(needle))
    .map(signal => ({
      ...signal,
      sampleCount: trace.samples.get(signal.path)?.length ?? 0,
    }))
}

/**
 * Find signal transitions within an explicit time window or centered around a timestamp or assertion failure.
 * @param trace - parsed waveform trace.
 * @param options - window bounds, center timestamp, or assertion signal trigger.
 * @param defaults - validated default window size when `windowPs` is omitted.
 * @returns resolved window bounds, optional trigger timestamp, and transitions sorted by time.
 * @throws PackHardwareError `WAVEFORM_SIGNAL_NOT_FOUND` when a named signal does not exist, or `WAVEFORM_INVALID_FORMAT`
 *   when bounds are invalid.
 */
export function findTransitions(
  trace: WaveformTrace,
  options: FindTransitionsOptions,
  defaults: Pick<WaveformAnalysisDefaults, 'defaultWindowPs'>,
): TransitionWindowResult {
  const halfWindow = options.windowPs ?? defaults.defaultWindowPs
  if (!Number.isFinite(halfWindow) || halfWindow < 0) {
    throw new PackHardwareError('Waveform transition windowPs must be a non-negative finite number', 'WAVEFORM_INVALID_FORMAT')
  }

  let triggerTimePs: number | undefined
  let startTimePs = options.startTimePs
  let endTimePs = options.endTimePs

  if (options.assertionSignal !== undefined) {
    const { samples } = requireSignal(trace, options.assertionSignal)
    const targetValue = (options.assertionValue ?? '1').trim().toLowerCase()
    const hit = samples.find(sample => sample.value.toLowerCase() === targetValue)
    if (hit !== undefined) {
      triggerTimePs = hit.timePs
      startTimePs = startTimePs ?? Math.max(trace.startTimePs, hit.timePs - halfWindow)
      endTimePs = endTimePs ?? Math.min(trace.endTimePs, hit.timePs + halfWindow)
    } else {
      return {
        startTimePs: startTimePs ?? trace.startTimePs,
        endTimePs: endTimePs ?? trace.endTimePs,
        transitions: [],
      }
    }
  } else if (options.centerTimePs !== undefined) {
    startTimePs = startTimePs ?? Math.max(trace.startTimePs, options.centerTimePs - halfWindow)
    endTimePs = endTimePs ?? Math.min(trace.endTimePs, options.centerTimePs + halfWindow)
  } else {
    startTimePs = startTimePs ?? trace.startTimePs
    endTimePs = endTimePs ?? trace.endTimePs
  }

  if (startTimePs > endTimePs) {
    throw new PackHardwareError(`Waveform window start (${startTimePs}) exceeds end (${endTimePs})`, 'WAVEFORM_INVALID_FORMAT')
  }

  const targetSignals: readonly WaveformSignal[] = options.signals === undefined
    ? trace.signals
    : options.signals.map(path => requireSignal(trace, path).signal)

  const transitions: WaveformTransition[] = []
  for (const signal of targetSignals) {
    const samples = trace.samples.get(signal.path) ?? []
    for (const transition of extractSignalTransitions(signal, samples, options.threshold)) {
      if (transition.timePs >= startTimePs && transition.timePs <= endTimePs) {
        transitions.push(transition)
      }
    }
  }
  transitions.sort((left, right) => left.timePs - right.timePs || left.signal.localeCompare(right.signal))
  return {
    startTimePs,
    endTimePs,
    ...(triggerTimePs === undefined ? {} : { triggerTimePs }),
    transitions,
  }
}

/**
 * Measure setup and hold margins of a data signal against every active edge of a clock signal.
 * Setup time is measured from the last data change strictly before the active clock edge; hold time is
 * measured to the earliest data change strictly after the clock edge (or at the clock edge when
 * `ignoreSimultaneousAtClockEdge` is `false`). Negative margins flag setup or hold violations.
 * @param trace - parsed waveform trace.
 * @param options - clock signal, data signal, clock polarity, and required setup/hold times in picoseconds.
 * @returns per-edge checks, violations, worst margins, and pass/fail verdict.
 * @throws PackHardwareError `WAVEFORM_SIGNAL_NOT_FOUND` or `WAVEFORM_INVALID_FORMAT`.
 */
export function measureSetupHold(trace: WaveformTrace, options: SetupHoldOptions): SetupHoldMeasurement {
  if (!Number.isFinite(options.requiredSetupPs) || options.requiredSetupPs < 0) {
    throw new PackHardwareError('requiredSetupPs must be a non-negative finite number', 'WAVEFORM_INVALID_FORMAT')
  }
  if (!Number.isFinite(options.requiredHoldPs) || options.requiredHoldPs < 0) {
    throw new PackHardwareError('requiredHoldPs must be a non-negative finite number', 'WAVEFORM_INVALID_FORMAT')
  }
  const clock = requireSignal(trace, options.clockSignal)
  const data = requireSignal(trace, options.dataSignal)
  const ignoreSimultaneous = options.ignoreSimultaneousAtClockEdge ?? true

  const startPs = options.startTimePs ?? trace.startTimePs
  const endPs = options.endTimePs ?? trace.endTimePs
  const clockEdges = extractSignalTransitions(clock.signal, clock.samples, options.threshold)
    .filter(transition => transition.from !== undefined && transition.edge === options.clockEdge)
    .filter(transition => transition.timePs >= startPs && transition.timePs <= endPs)

  // Only real changes (excluding the initial value assignment at trace start) constrain setup/hold.
  const dataChanges = extractSignalTransitions(data.signal, data.samples, options.threshold)
    .filter(transition => transition.from !== undefined)
    .map(transition => transition.timePs)

  const checks: SetupHoldCheck[] = []
  let worstSetupMarginPs: number | undefined
  let worstHoldMarginPs: number | undefined

  for (const edge of clockEdges) {
    const clockTimePs = edge.timePs
    let lastBefore: number | undefined
    let nextAfter: number | undefined
    for (const changeTime of dataChanges) {
      if (changeTime < clockTimePs) {
        lastBefore = changeTime
      } else if (changeTime === clockTimePs) {
        if (!ignoreSimultaneous) {
          lastBefore = changeTime
          nextAfter = nextAfter ?? changeTime
        }
      } else {
        nextAfter = changeTime
        break
      }
    }

    const observedSetupPs = lastBefore === undefined ? undefined : clockTimePs - lastBefore
    const observedHoldPs = nextAfter === undefined ? undefined : nextAfter - clockTimePs
    const setupMarginPs = observedSetupPs === undefined ? undefined : observedSetupPs - options.requiredSetupPs
    const holdMarginPs = observedHoldPs === undefined ? undefined : observedHoldPs - options.requiredHoldPs
    const setupViolated = setupMarginPs !== undefined && setupMarginPs < 0
    const holdViolated = holdMarginPs !== undefined && holdMarginPs < 0

    if (setupMarginPs !== undefined && (worstSetupMarginPs === undefined || setupMarginPs < worstSetupMarginPs)) {
      worstSetupMarginPs = setupMarginPs
    }
    if (holdMarginPs !== undefined && (worstHoldMarginPs === undefined || holdMarginPs < worstHoldMarginPs)) {
      worstHoldMarginPs = holdMarginPs
    }

    checks.push({
      clockTimePs,
      lastDataChangeBeforePs: lastBefore,
      nextDataChangeAfterPs: nextAfter,
      observedSetupPs,
      observedHoldPs,
      setupMarginPs,
      holdMarginPs,
      setupViolated,
      holdViolated,
    })
  }

  const violations = checks.filter(check => check.setupViolated || check.holdViolated)
  return {
    clockSignal: options.clockSignal,
    dataSignal: options.dataSignal,
    clockEdge: options.clockEdge,
    requiredSetupPs: options.requiredSetupPs,
    requiredHoldPs: options.requiredHoldPs,
    checks,
    violations,
    worstSetupMarginPs,
    worstHoldMarginPs,
    passed: violations.length === 0,
  }
}

/**
 * Measure propagation delays by pairing each matching edge on `fromSignal` with the earliest subsequent
 * matching edge on `toSignal`.
 * @param trace - parsed waveform trace.
 * @param options - source/destination signals, edge filters, and optional maximum delay bound.
 * @returns paired delay observations with minimum, maximum, and arithmetic mean in picoseconds.
 * @throws PackHardwareError `WAVEFORM_SIGNAL_NOT_FOUND` or `WAVEFORM_INVALID_FORMAT`.
 */
export function measurePropagationDelay(trace: WaveformTrace, options: PropagationDelayOptions): PropagationDelayResult {
  const fromEdge: EdgeKind = options.fromEdge ?? 'change'
  const toEdge: EdgeKind = options.toEdge ?? 'change'
  if (options.maxDelayPs !== undefined && (!Number.isFinite(options.maxDelayPs) || options.maxDelayPs < 0)) {
    throw new PackHardwareError('maxDelayPs must be a non-negative finite number', 'WAVEFORM_INVALID_FORMAT')
  }
  const source = requireSignal(trace, options.fromSignal)
  const dest = requireSignal(trace, options.toSignal)

  const fromTimes = extractSignalTransitions(source.signal, source.samples, options.threshold)
    .filter(transition => transition.from !== undefined && matchesEdge(transition.edge, fromEdge))
    .map(transition => transition.timePs)
  const toTimes = extractSignalTransitions(dest.signal, dest.samples, options.threshold)
    .filter(transition => transition.from !== undefined && matchesEdge(transition.edge, toEdge))
    .map(transition => transition.timePs)

  const delays: PropagationDelaySample[] = []
  let destIndex = 0
  for (const fromTimePs of fromTimes) {
    while (destIndex < toTimes.length && (toTimes[destIndex] ?? -1) < fromTimePs) {
      destIndex += 1
    }
    const toTimePs = toTimes[destIndex]
    if (toTimePs === undefined) break
    const delayPs = toTimePs - fromTimePs
    if (options.maxDelayPs === undefined || delayPs <= options.maxDelayPs) {
      delays.push({ fromTimePs, toTimePs, delayPs })
      destIndex += 1
    }
  }

  if (delays.length === 0) {
    return {
      fromSignal: options.fromSignal,
      toSignal: options.toSignal,
      fromEdge,
      toEdge,
      delays,
      minDelayPs: undefined,
      maxDelayPs: undefined,
      avgDelayPs: undefined,
    }
  }
  let minDelayPs = Number.POSITIVE_INFINITY
  let maxDelayPs = Number.NEGATIVE_INFINITY
  let sum = 0
  for (const sample of delays) {
    if (sample.delayPs < minDelayPs) minDelayPs = sample.delayPs
    if (sample.delayPs > maxDelayPs) maxDelayPs = sample.delayPs
    sum += sample.delayPs
  }
  return {
    fromSignal: options.fromSignal,
    toSignal: options.toSignal,
    fromEdge,
    toEdge,
    delays,
    minDelayPs,
    maxDelayPs,
    avgDelayPs: sum / delays.length,
  }
}

/**
 * Measure period statistics and mean frequency (in Hertz) from consecutive matching edges of a signal.
 * @param trace - parsed waveform trace.
 * @param options - target signal, edge polarity, optional window, and optional analog threshold.
 * @returns edge count, period count, min/max/avg period in picoseconds, and frequency in Hertz.
 * @throws PackHardwareError `WAVEFORM_SIGNAL_NOT_FOUND`.
 */
export function measureFrequency(trace: WaveformTrace, options: FrequencyOptions): FrequencyMeasurement {
  const edge = options.edge ?? 'rising'
  const target = requireSignal(trace, options.signal)
  const startPs = options.startTimePs ?? trace.startTimePs
  const endPs = options.endTimePs ?? trace.endTimePs

  const edgeTimes = extractSignalTransitions(target.signal, target.samples, options.threshold)
    .filter(transition => transition.from !== undefined && transition.edge === edge)
    .filter(transition => transition.timePs >= startPs && transition.timePs <= endPs)
    .map(transition => transition.timePs)

  if (edgeTimes.length < 2) {
    return {
      signal: options.signal,
      edge,
      edgeCount: edgeTimes.length,
      periodCount: 0,
      minPeriodPs: undefined,
      maxPeriodPs: undefined,
      avgPeriodPs: undefined,
      frequencyHz: undefined,
    }
  }

  let minPeriodPs = Number.POSITIVE_INFINITY
  let maxPeriodPs = Number.NEGATIVE_INFINITY
  let sum = 0
  const periodCount = edgeTimes.length - 1
  for (let index = 1; index < edgeTimes.length; index += 1) {
    const period = (edgeTimes[index] ?? 0) - (edgeTimes[index - 1] ?? 0)
    if (period < minPeriodPs) minPeriodPs = period
    if (period > maxPeriodPs) maxPeriodPs = period
    sum += period
  }
  const avgPeriodPs = sum / periodCount
  return {
    signal: options.signal,
    edge,
    edgeCount: edgeTimes.length,
    periodCount,
    minPeriodPs,
    maxPeriodPs,
    avgPeriodPs,
    frequencyHz: avgPeriodPs > 0 ? 1e12 / avgPeriodPs : undefined,
  }
}

function sampleValueAt(samples: readonly WaveformSample[], timePs: number): string {
  // Binary search for the latest sample with sample.timePs <= timePs.
  let lo = 0
  let hi = samples.length - 1
  let best = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const candidate = samples[mid]
    if (candidate !== undefined && candidate.timePs <= timePs) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best < 0 ? 'x' : (samples[best]?.value ?? 'x')
}

function formatBusLabel(signal: WaveformSignal, raw: string): string {
  if (signal.kind === 'analog') {
    const num = Number(raw)
    return Number.isFinite(num) ? num.toPrecision(3) : raw
  }
  if (/^[01]+$/u.test(raw)) {
    const hexWidth = Math.ceil(signal.width / 4)
    return `0x${BigInt(`0b${raw}`).toString(16).toUpperCase().padStart(hexWidth, '0')}`
  }
  return raw
}

/**
 * Sample selected waveform signals into a WaveDrom JSON specification ready for `ctx.render` (`kind: 'wavedrom'`).
 * @param trace - parsed waveform trace.
 * @param options - signals, time span, sample count, and optional header title.
 * @param defaults - validated sample and signal ceilings.
 * @returns a WaveDrom JSON object.
 * @throws PackHardwareError `WAVEFORM_SIGNAL_NOT_FOUND`, `WAVEFORM_INVALID_FORMAT`, or `WAVEFORM_LIMIT_EXCEEDED`.
 */
export function exportWaveDrom(
  trace: WaveformTrace,
  options: WaveDromExportOptions,
  defaults: Pick<WaveformAnalysisDefaults, 'defaultWaveDromSamples' | 'maxWaveDromSamples' | 'maxWaveDromSignals'>,
): WaveDromSpec {
  if (options.signals.length === 0) {
    throw new PackHardwareError('WaveDrom export requires at least one signal path', 'WAVEFORM_INVALID_FORMAT')
  }
  if (options.signals.length > defaults.maxWaveDromSignals) {
    throw new PackHardwareError(`WaveDrom export exceeds maxWaveDromSignals (${defaults.maxWaveDromSignals})`, 'WAVEFORM_LIMIT_EXCEEDED')
  }
  const slotCount = options.samples ?? defaults.defaultWaveDromSamples
  if (!Number.isInteger(slotCount) || slotCount < 2) {
    throw new PackHardwareError('WaveDrom samples must be an integer >= 2', 'WAVEFORM_INVALID_FORMAT')
  }
  if (slotCount > defaults.maxWaveDromSamples) {
    throw new PackHardwareError(`WaveDrom samples (${slotCount}) exceed maxWaveDromSamples (${defaults.maxWaveDromSamples})`, 'WAVEFORM_LIMIT_EXCEEDED')
  }

  const startPs = options.startTimePs ?? trace.startTimePs
  const endPs = options.endTimePs ?? trace.endTimePs
  if (startPs > endPs) {
    throw new PackHardwareError(`WaveDrom window start (${startPs}) exceeds end (${endPs})`, 'WAVEFORM_INVALID_FORMAT')
  }
  const stepPs = slotCount > 1 ? (endPs - startPs) / (slotCount - 1) : 0

  const rows: WaveDromSignalRow[] = options.signals.map((signalPath) => {
    const { signal, samples } = requireSignal(trace, signalPath)
    let wave = ''
    const data: string[] = []
    let prevValue: string | undefined
    const isSingleBitDigital = signal.kind === 'digital' && signal.width === 1

    for (let slot = 0; slot < slotCount; slot += 1) {
      const t = startPs + slot * stepPs
      const current = sampleValueAt(samples, t)
      if (prevValue !== undefined && current === prevValue) {
        wave += '.'
      } else if (isSingleBitDigital) {
        wave += current === '0' || current === '1' || current === 'x' || current === 'z' ? current : 'x'
      } else {
        wave += '='
        data.push(formatBusLabel(signal, current))
      }
      prevValue = current
    }

    return data.length > 0 ? { name: signal.path, wave, data } : { name: signal.path, wave }
  })

  return {
    signal: rows,
    head: { text: options.title ?? `Waveform ${trace.sourcePath}` },
    foot: { text: `Window: ${startPs} ps .. ${endPs} ps (${slotCount} samples)` },
  }
}
