/**
 * IEEE 1364 Value Change Dump (VCD) parser supporting hierarchical scopes, aliased identifiers,
 * scalar/vector/real values, and resource-bounded parsing normalized to picoseconds.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/waveform/vcd
 */

import { PackHardwareError } from '../errors.ts'
import type { TimescaleUnit, WaveformParseLimits, WaveformSample, WaveformSignal, WaveformTrace } from './types.ts'

const TIMESCALE_TO_PS: Readonly<Record<TimescaleUnit, number>> = {
  s: 1e12,
  ms: 1e9,
  us: 1e6,
  ns: 1e3,
  ps: 1,
  fs: 1e-3,
}

const TIMESCALE_PATTERN = /^(\d+)\s*(fs|ps|ns|us|ms|s)$/iu

function invalid(message: string): never {
  throw new PackHardwareError(`VCD parse error: ${message}`, 'WAVEFORM_INVALID_FORMAT')
}

function limitExceeded(message: string): never {
  throw new PackHardwareError(`VCD limit exceeded: ${message}`, 'WAVEFORM_LIMIT_EXCEEDED')
}

function parseTimescale(raw: string): { readonly timescalePs: number; readonly timeUnit: TimescaleUnit } {
  const cleaned = raw.trim().replace(/\s+/gu, ' ')
  const match = TIMESCALE_PATTERN.exec(cleaned)
  if (match === null) invalid(`unsupported $timescale "${cleaned}"`)
  const magnitude = Number(match[1])
  const unitRaw = (match[2] ?? '').toLowerCase()
  if (!Number.isFinite(magnitude) || magnitude <= 0 || !(unitRaw in TIMESCALE_TO_PS)) {
    invalid(`invalid $timescale magnitude or unit "${cleaned}"`)
  }
  const timeUnit = unitRaw as TimescaleUnit
  return { timescalePs: magnitude * TIMESCALE_TO_PS[timeUnit], timeUnit }
}

/**
 * Normalize a VCD signal bit value (scalar or binary vector) to lowercase canonical form.
 * @param raw - value text without the `b`/`B` prefix.
 * @returns canonical lowercase string.
 */
function normalizeDigitalValue(raw: string): string {
  const lower = raw.trim().toLowerCase()
  return lower.length === 0 ? 'x' : lower
}

interface ParsedHeader {
  readonly timescalePs: number
  readonly timeUnit: TimescaleUnit
  readonly signals: readonly WaveformSignal[]
  readonly idToPaths: ReadonlyMap<string, readonly string[]>
  readonly bodyOffset: number
}

function parseHeader(text: string, limits: WaveformParseLimits): ParsedHeader {
  const endDefIndex = text.indexOf('$enddefinitions')
  if (endDefIndex < 0) invalid('missing $enddefinitions directive')
  const endMarkerIndex = text.indexOf('$end', endDefIndex + '$enddefinitions'.length)
  if (endMarkerIndex < 0) invalid('unterminated $enddefinitions block')
  const headerText = text.slice(0, endMarkerIndex + '$end'.length)
  const bodyOffset = endMarkerIndex + '$end'.length

  const tokens = headerText.match(/\S+/gu) ?? []
  let timescalePs = 1000
  let timeUnit: TimescaleUnit = 'ns'
  const scopeStack: string[] = []
  const signals: WaveformSignal[] = []
  const seenPaths = new Set<string>()
  const idToPaths = new Map<string, string[]>()

  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]
    index += 1
    if (token === '$timescale') {
      const parts: string[] = []
      while (index < tokens.length && tokens[index] !== '$end') {
        parts.push(tokens[index] ?? '')
        index += 1
      }
      if (tokens[index] !== '$end') invalid('unterminated $timescale block')
      index += 1
      const parsed = parseTimescale(parts.join(' '))
      timescalePs = parsed.timescalePs
      timeUnit = parsed.timeUnit
    } else if (token === '$scope') {
      // $scope <type> <identifier> $end
      const scopeType = tokens[index]
      const scopeName = tokens[index + 1]
      if (scopeType === undefined || scopeName === undefined) invalid('malformed $scope declaration')
      index += 2
      while (index < tokens.length && tokens[index] !== '$end') index += 1
      if (tokens[index] !== '$end') invalid('unterminated $scope block')
      index += 1
      scopeStack.push(scopeName)
    } else if (token === '$upscope') {
      if (scopeStack.length === 0) invalid('$upscope without matching $scope')
      scopeStack.pop()
      while (index < tokens.length && tokens[index] !== '$end') index += 1
      if (tokens[index] !== '$end') invalid('unterminated $upscope block')
      index += 1
    } else if (token === '$var') {
      // $var <type> <size> <id> <reference> [<bitselect>] $end
      const varType = tokens[index]
      const widthToken = tokens[index + 1]
      const id = tokens[index + 2]
      const ref = tokens[index + 3]
      if (varType === undefined || widthToken === undefined || id === undefined || ref === undefined) {
        invalid('malformed $var declaration')
      }
      index += 4
      while (index < tokens.length && tokens[index] !== '$end') index += 1
      if (tokens[index] !== '$end') invalid('unterminated $var block')
      index += 1
      const width = Number(widthToken)
      if (!Number.isInteger(width) || width < 1) invalid(`invalid width "${widthToken}" for signal "${ref}"`)
      if (signals.length >= limits.maxWaveformSignals) {
        limitExceeded(`signal count exceeds maxWaveformSignals (${limits.maxWaveformSignals})`)
      }
      const cleanName = ref.replace(/\[\d+(?::\d+)?\]$/u, '')
      const scope = [...scopeStack]
      const path = scope.length === 0 ? cleanName : `${scope.join('.')}.${cleanName}`
      if (!seenPaths.has(path)) {
        seenPaths.add(path)
        const isReal = varType.toLowerCase() === 'real' || varType.toLowerCase() === 'realtime'
        signals.push({
          id,
          path,
          name: cleanName,
          scope,
          width,
          kind: isReal ? 'analog' : 'digital',
          varType,
        })
        const existing = idToPaths.get(id)
        if (existing === undefined) idToPaths.set(id, [path])
        else existing.push(path)
      }
    } else if (token === '$date' || token === '$version' || token === '$comment') {
      while (index < tokens.length && tokens[index] !== '$end') index += 1
      if (tokens[index] !== '$end') invalid(`unterminated ${token} block`)
      index += 1
    } else if (token === '$enddefinitions') {
      break
    }
  }

  if (signals.length === 0) invalid('no $var signal declarations found in header')
  return { timescalePs, timeUnit, signals, idToPaths, bodyOffset }
}

/**
 * Parse an IEEE 1364 VCD text document into a normalized {@link WaveformTrace}.
 * @param text - UTF-8 VCD document text.
 * @param sourcePath - path or identifier attached to the returned trace.
 * @param limits - byte, signal, and event bounds from validated configuration.
 * @returns parsed trace with timestamps normalized to picoseconds.
 * @throws PackHardwareError `WAVEFORM_INVALID_FORMAT` on malformed VCD syntax or `WAVEFORM_LIMIT_EXCEEDED` when bounds are exceeded.
 */
export function parseVcd(text: string, sourcePath: string, limits: WaveformParseLimits): WaveformTrace {
  const byteLength = Buffer.byteLength(text, 'utf8')
  if (byteLength > limits.maxWaveformBytes) {
    limitExceeded(`size ${byteLength} bytes exceeds maxWaveformBytes (${limits.maxWaveformBytes})`)
  }
  const header = parseHeader(text, limits)
  const samplesMap = new Map<string, WaveformSample[]>()
  for (const signal of header.signals) samplesMap.set(signal.path, [])

  let currentTimePs = 0
  let eventCount = 0
  let minTimePs = Number.POSITIVE_INFINITY
  let maxTimePs = Number.NEGATIVE_INFINITY

  const pushSample = (id: string, sample: WaveformSample): void => {
    const paths = header.idToPaths.get(id)
    if (paths === undefined) return
    for (const path of paths) {
      eventCount += 1
      if (eventCount > limits.maxWaveformEvents) {
        limitExceeded(`event count exceeds maxWaveformEvents (${limits.maxWaveformEvents})`)
      }
      const list = samplesMap.get(path)
      if (list !== undefined) {
        // Collapse duplicate writes to the same signal at the same timestamp (last write wins).
        const last = list[list.length - 1]
        if (last !== undefined && last.timePs === sample.timePs) {
          list[list.length - 1] = sample
        } else {
          list.push(sample)
        }
      }
    }
    if (sample.timePs < minTimePs) minTimePs = sample.timePs
    if (sample.timePs > maxTimePs) maxTimePs = sample.timePs
  }

  const body = text.slice(header.bodyOffset)
  const lines = body.split(/\r?\n/u)
  let inComment = false

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (inComment) {
      if (line.includes('$end')) inComment = false
      continue
    }
    if (line.startsWith('$comment')) {
      if (!line.includes('$end')) inComment = true
      continue
    }
    if (line.startsWith('$')) {
      // Skip $dumpvars, $dumpoff, $dumpon, $dumpall, and $end markers.
      continue
    }
    if (line.startsWith('#')) {
      const tickText = line.slice(1).trim()
      const ticks = Number(tickText)
      if (!Number.isFinite(ticks) || ticks < 0) invalid(`invalid timestamp "${line}"`)
      const nextTimePs = ticks * header.timescalePs
      if (nextTimePs < currentTimePs) invalid(`non-monotonic timestamp "${line}"`)
      currentTimePs = nextTimePs
      if (currentTimePs < minTimePs) minTimePs = currentTimePs
      if (currentTimePs > maxTimePs) maxTimePs = currentTimePs
      continue
    }
    const first = line[0]
    if (first === 'b' || first === 'B') {
      const spaceIndex = line.search(/\s/u)
      if (spaceIndex < 2) invalid(`malformed vector value "${line}"`)
      const value = normalizeDigitalValue(line.slice(1, spaceIndex))
      const id = line.slice(spaceIndex).trim()
      if (id.length === 0) invalid(`missing identifier in vector value "${line}"`)
      pushSample(id, { timePs: currentTimePs, value })
    } else if (first === 'r' || first === 'R') {
      const spaceIndex = line.search(/\s/u)
      if (spaceIndex < 2) invalid(`malformed real value "${line}"`)
      const numText = line.slice(1, spaceIndex).trim()
      const numericValue = Number(numText)
      if (!Number.isFinite(numericValue)) invalid(`non-finite real value "${line}"`)
      const id = line.slice(spaceIndex).trim()
      if (id.length === 0) invalid(`missing identifier in real value "${line}"`)
      pushSample(id, { timePs: currentTimePs, value: numText, numericValue })
    } else if (first === '0' || first === '1' || first === 'x' || first === 'X' || first === 'z' || first === 'Z') {
      const id = line.slice(1).trim()
      if (id.length === 0) invalid(`missing identifier in scalar value "${line}"`)
      pushSample(id, { timePs: currentTimePs, value: first.toLowerCase() })
    } else {
      invalid(`unrecognized value-change line "${line}"`)
    }
  }

  return {
    format: 'vcd',
    sourcePath,
    timescalePs: header.timescalePs,
    timeUnit: header.timeUnit,
    startTimePs: Number.isFinite(minTimePs) ? minTimePs : 0,
    endTimePs: Number.isFinite(maxTimePs) ? maxTimePs : 0,
    signals: header.signals,
    samples: samplesMap,
  }
}
