/** Validates and projects native process health before exposing it to a browser. */
import type { CaptureSnapshot, CaptureState, QQHealth, SourceHealth } from './capture-types.ts'
import { MessageError } from './errors.ts'

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new MessageError('decode_failed', 'The capture status could not be read.')
  return value as Record<string, unknown>
}

/**
 * Project fixed provider states and an optional bounded PNG image; discard all other upstream fields.
 * @param value - native provider status.
 * @returns sanitized login facts, never an authorization token.
 */
export function qqHealth(value: unknown): QQHealth {
  const row = record(value)
  const allowed = ['stopped', 'starting', 'running', 'exited', 'unavailable'] as const
  const providerState = allowed.find(item => item === row.state)
  if (providerState === undefined) throw new MessageError('decode_failed', 'The QQ provider status could not be read.')
  const authorization = (['idle', 'validating', 'valid', 'invalid', 'error'] as const).find(item => item === row.authorization)
  const png = row.qr_png_base64
  if (png !== undefined && (typeof png !== 'string' || png.length > 262144 || !/^[A-Za-z0-9+/=]+$/.test(png))) {
    throw new MessageError('decode_failed', 'The QQ login image could not be read.')
  }
  return { state: providerState, online: row.online === true,
    ...authorization === undefined ? {} : { authorization }, ...typeof png === 'string' ? { qrPngBase64: png } : {},
  }
}
function state(value: unknown): CaptureState {
  switch (value) {
    case 'starting': case 'scanning': case 'waiting': case 'paused': case 'error': case 'blocked': return value
    default: throw new MessageError('decode_failed', 'The capture status could not be read.')
  }
}

/**
 * Projects only content-free health fields from a native capture_list result.
 * @param value - untrusted native JSON response.
 * @returns validated browser status with no native configuration attached.
 */
export function captureHealth(value: unknown): CaptureSnapshot {
  const result = record(value)
  if (!Array.isArray(result.sources)) throw new MessageError('decode_failed', 'The capture status could not be read.')
  const sources: SourceHealth[] = result.sources.map((item: unknown) => {
    const row = record(item), source = record(row.source), status = record(row.status)
    if (typeof source.id !== 'string' || typeof row.enabled !== 'boolean'
      || (status.sync_pending !== undefined && typeof status.sync_pending !== 'boolean')
      || (status.locked_databases !== undefined && (typeof status.locked_databases !== 'number' || !Number.isSafeInteger(status.locked_databases) || status.locked_databases < 0))
      || (status.observations !== undefined && (typeof status.observations !== 'number' || !Number.isSafeInteger(status.observations) || status.observations < 0))
      || (status.last_success_ms !== undefined && (typeof status.last_success_ms !== 'string' || !/^\d+$/.test(status.last_success_ms)))
      || (status.error !== undefined && status.error !== null && (typeof status.error !== 'string' || !/^[a-z_]{1,64}$/.test(status.error)))) throw new MessageError('decode_failed', 'The capture status could not be read.')
    return { id: source.id, enabled: row.enabled, state: state(status.state), observations: status.observations ?? null,
      lastSuccessMs: status.last_success_ms ?? null, error: status.error ?? null,
      ...status.sync_pending === true ? { syncPending: true } : {},
      ...status.locked_databases === undefined ? {} : { lockedDatabases: status.locked_databases },
    }
  })
  return { runtime: 'ready', sources }
}
