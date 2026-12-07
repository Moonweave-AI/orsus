/**
 * SPICE raw waveform parser supporting ngspice and Xyce ASCII (`Values:`) and IEEE-754 little-endian
 * binary (`Binary:`) `.raw` files, normalized to picoseconds for transient traces.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/waveform/spice
 */

import { PackHardwareError } from '../errors.ts'
import type { WaveformParseLimits, WaveformSample, WaveformSignal, WaveformTrace } from './types.ts'

function invalid(message: string): never {
  throw new PackHardwareError(`SPICE raw parse error: ${message}`, 'WAVEFORM_INVALID_FORMAT')
}

function limitExceeded(message: string): never {
  throw new PackHardwareError(`SPICE raw limit exceeded: ${message}`, 'WAVEFORM_LIMIT_EXCEEDED')
}

interface SpiceVariable {
  readonly index: number
  readonly name: string
  readonly varType: string
}

interface SpiceHeader {
  readonly flags: readonly string[]
  readonly numVariables: number
  readonly numPoints: number
  readonly variables: readonly SpiceVariable[]
  readonly dataKind: 'ascii' | 'binary'
  readonly dataByteOffset: number
}

function findHeaderSplit(bytes: Uint8Array): { readonly headerText: string; readonly dataKind: 'ascii' | 'binary'; readonly dataByteOffset: number } {
  const decoder = new TextDecoder('utf8')
  const probeText = decoder.decode(bytes)
  const valuesMatch = /^Values:\s*\r?\n/mu.exec(probeText)
  const binaryMatch = /^Binary:\s*\r?\n/mu.exec(probeText)
  const pick = valuesMatch !== null && (binaryMatch === null || valuesMatch.index < binaryMatch.index)
    ? { kind: 'ascii' as const, match: valuesMatch }
    : binaryMatch !== null
      ? { kind: 'binary' as const, match: binaryMatch }
      : undefined
  if (pick === undefined) invalid('missing Values: or Binary: section')
  const headerPrefix = probeText.slice(0, pick.match.index + pick.match[0].length)
  return {
    headerText: probeText.slice(0, pick.match.index),
    dataKind: pick.kind,
    dataByteOffset: Buffer.byteLength(headerPrefix, 'utf8'),
  }
}

function parseSpiceHeader(bytes: Uint8Array, limits: WaveformParseLimits): SpiceHeader {
  const { headerText, dataKind, dataByteOffset } = findHeaderSplit(bytes)
  const lines = headerText.split(/\r?\n/u)
  let flags: string[] = ['real']
  let numVariables = -1
  let numPoints = -1
  const variables: SpiceVariable[] = []
  let inVariables = false

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (inVariables) {
      const match = /^(\d+)\s+(\S+)\s+(\S+)/u.exec(line)
      if (match === null) {
        inVariables = false
      } else {
        const index = Number(match[1])
        const name = match[2] ?? ''
        const varType = match[3] ?? 'unknown'
        variables.push({ index, name, varType })
        continue
      }
    }
    if (line.startsWith('Flags:')) {
      flags = line.slice('Flags:'.length).trim().toLowerCase().split(/\s+/u).filter(Boolean)
    } else if (line.startsWith('No. Variables:')) {
      numVariables = Number(line.slice('No. Variables:'.length).trim())
    } else if (line.startsWith('No. Points:')) {
      numPoints = Number(line.slice('No. Points:'.length).trim())
    } else if (line.startsWith('Variables:')) {
      inVariables = true
    }
  }

  if (!Number.isInteger(numVariables) || numVariables < 2) {
    invalid('No. Variables must be an integer >= 2 (independent axis plus at least one signal)')
  }
  if (!Number.isInteger(numPoints) || numPoints < 0) invalid('No. Points must be a non-negative integer')
  if (variables.length !== numVariables) {
    invalid(`expected ${numVariables} variable definitions, found ${variables.length}`)
  }
  if (numVariables > limits.maxWaveformSignals) {
    limitExceeded(`variable count ${numVariables} exceeds maxWaveformSignals (${limits.maxWaveformSignals})`)
  }
  if (numPoints * (numVariables - 1) > limits.maxWaveformEvents) {
    limitExceeded(`sample count exceeds maxWaveformEvents (${limits.maxWaveformEvents})`)
  }

  return { flags, numVariables, numPoints, variables, dataKind, dataByteOffset }
}

function parseRealToken(token: string): number {
  // Complex values in SPICE ASCII appear as `real,imag`; keep the real part for scalar waveforms.
  const primary = token.split(',', 1)[0] ?? ''
  const value = Number(primary)
  if (!Number.isFinite(value)) invalid(`non-finite SPICE numeric value "${token}"`)
  return value
}

/**
 * Parse a SPICE raw file (ASCII or binary) into a normalized {@link WaveformTrace}.
 * Transient `time` axes in seconds are converted to picoseconds (`seconds * 1e12`).
 * @param input - raw text or bytes of the SPICE `.raw` file.
 * @param sourcePath - path or identifier attached to the returned trace.
 * @param limits - byte, signal, and event bounds from validated configuration.
 * @returns parsed analog waveform trace.
 * @throws PackHardwareError `WAVEFORM_INVALID_FORMAT` on malformed SPICE syntax or `WAVEFORM_LIMIT_EXCEEDED` when bounds are exceeded.
 */
export function parseSpiceRaw(input: string | Uint8Array, sourcePath: string, limits: WaveformParseLimits): WaveformTrace {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : input
  if (bytes.byteLength > limits.maxWaveformBytes) {
    limitExceeded(`size ${bytes.byteLength} bytes exceeds maxWaveformBytes (${limits.maxWaveformBytes})`)
  }
  const header = parseSpiceHeader(bytes, limits)
  const isComplex = header.flags.includes('complex')
  const axisVar = header.variables[0]
  if (axisVar === undefined) invalid('missing independent axis variable')
  const isTimeAxis = axisVar.varType.toLowerCase() === 'time' || axisVar.name.toLowerCase() === 'time'
  const axisScaleToPs = isTimeAxis ? 1e12 : 1

  const signals: WaveformSignal[] = header.variables.slice(1).map(variable => ({
    id: String(variable.index),
    path: variable.name,
    name: variable.name,
    scope: [],
    width: 1,
    kind: 'analog',
    varType: variable.varType,
  }))
  const samplesMap = new Map<string, WaveformSample[]>()
  for (const signal of signals) samplesMap.set(signal.path, [])

  let minTimePs = Number.POSITIVE_INFINITY
  let maxTimePs = Number.NEGATIVE_INFINITY

  if (header.dataKind === 'ascii') {
    const body = new TextDecoder('utf8').decode(bytes.subarray(header.dataByteOffset))
    const tokens = body.trim().split(/\s+/u).filter(Boolean)
    const stride = header.numVariables + 1 // point index + numVariables values
    if (tokens.length < header.numPoints * stride) {
      invalid(`expected at least ${header.numPoints * stride} ASCII tokens, found ${tokens.length}`)
    }
    for (let point = 0; point < header.numPoints; point += 1) {
      const base = point * stride
      const axisValue = parseRealToken(tokens[base + 1] ?? '')
      const timePs = axisValue * axisScaleToPs
      if (timePs < minTimePs) minTimePs = timePs
      if (timePs > maxTimePs) maxTimePs = timePs
      for (let varIdx = 1; varIdx < header.numVariables; varIdx += 1) {
        const value = parseRealToken(tokens[base + 1 + varIdx] ?? '')
        const signal = signals[varIdx - 1]
        if (signal !== undefined) {
          samplesMap.get(signal.path)?.push({ timePs, value: String(value), numericValue: value })
        }
      }
    }
  } else {
    const valuesPerVar = isComplex ? 2 : 1
    const bytesPerPoint = header.numVariables * valuesPerVar * 8
    const requiredBytes = header.dataByteOffset + header.numPoints * bytesPerPoint
    if (bytes.byteLength < requiredBytes) {
      invalid(`truncated binary payload: need ${requiredBytes} bytes, found ${bytes.byteLength}`)
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset + header.dataByteOffset, header.numPoints * bytesPerPoint)
    for (let point = 0; point < header.numPoints; point += 1) {
      const pointOffset = point * bytesPerPoint
      const axisValue = view.getFloat64(pointOffset, true)
      const timePs = axisValue * axisScaleToPs
      if (timePs < minTimePs) minTimePs = timePs
      if (timePs > maxTimePs) maxTimePs = timePs
      for (let varIdx = 1; varIdx < header.numVariables; varIdx += 1) {
        const value = view.getFloat64(pointOffset + varIdx * valuesPerVar * 8, true)
        const signal = signals[varIdx - 1]
        if (signal !== undefined) {
          samplesMap.get(signal.path)?.push({ timePs, value: String(value), numericValue: value })
        }
      }
    }
  }

  return {
    format: 'spice-raw',
    sourcePath,
    timescalePs: 1,
    timeUnit: 'ps',
    startTimePs: Number.isFinite(minTimePs) ? minTimePs : 0,
    endTimePs: Number.isFinite(maxTimePs) ? maxTimePs : 0,
    signals,
    samples: samplesMap,
  }
}
