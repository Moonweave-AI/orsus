/** Staged source settings. Saving a source submits every resource limit explicitly. */
import { randomUUID } from '@moonweaveai/cantilune-util-crypto'
export const sourceFields = ['id', 'root', 'accountId', 'readerExecutable', 'readerSha256', 'intervalMs', 'timeoutMs', 'checkIntervalMs', 'maxTextBytes', 'batchRows', 'batchBytes', 'mediaMaxBytes', 'mediaMaxPixels', 'mediaFileRoots'] as const
/** Editable fields of a named WeChat source. */
export type SourceField = typeof sourceFields[number]
/** A local row key keeps focus stable when source names are edited. */
export type SourceDraft = Record<SourceField, string> & { key: string; enabled: boolean }
/** JSON values persisted by the source configuration editor. */
export type SourceValue = Record<Exclude<SourceField, 'mediaMaxBytes' | 'mediaMaxPixels' | 'mediaFileRoots'>, string | number> & { enabled: boolean; media?: { max_bytes: number; max_pixels: number; file_roots?: string[] } }

function fileRoots(text: string): string[] | undefined {
  if (text.trim() === '') return []
  try {
    const paths: unknown = JSON.parse(text)
    if (Array.isArray(paths) && paths.length <= 16 && paths.every((path): path is string =>
      typeof path === 'string' && /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(path) && !path.split(/[\\/]/).includes('..'))) return paths
  } catch (_error) {
    return undefined
  }
  return undefined
}

/**
 * Read accepted source configuration without starting any source or importing Host modules.
 * @param value - accepted JSON field from the profile.
 * @returns editable source rows.
 */
export function readSources(value: unknown): SourceDraft[] {
  if (!Array.isArray(value)) return []
  return value.map((item: unknown, index) => {
    const record = typeof item === 'object' && item !== null ? item as Record<string, unknown> : {}
    const media = typeof record.media === 'object' && record.media !== null ? record.media as Record<string, unknown> : {}
    const text = (key: SourceField) => typeof record[key] === 'string' || typeof record[key] === 'number' ? String(record[key]) : ''
    return { key: `accepted-${index}`, enabled: record.enabled === true,
      mediaMaxBytes: typeof media.max_bytes === 'number' ? String(media.max_bytes) : '',
      mediaFileRoots: Array.isArray(media.file_roots) && media.file_roots.length > 0 ? JSON.stringify(media.file_roots) : '',
      mediaMaxPixels: typeof media.max_pixels === 'number' ? String(media.max_pixels) : '',
      id: text('id'), root: text('root'), accountId: text('accountId'), readerExecutable: text('readerExecutable'), readerSha256: text('readerSha256'),
      intervalMs: text('intervalMs'), timeoutMs: text('timeoutMs'), checkIntervalMs: text('checkIntervalMs'), maxTextBytes: text('maxTextBytes'), batchRows: text('batchRows'), batchBytes: text('batchBytes'),
    }
  })
}

/**
 * Stages a disabled source; suggested limits remain editable and are persisted on Save.
 * @param sources - existing rows used to select a non-conflicting configuration name.
 * @returns a new row with no filesystem or account authorization.
 */
export function newSource(sources: readonly SourceDraft[]): SourceDraft {
  let index = sources.length + 1
  while (sources.some(source => source.id === `wechat-${index}`)) index++
  return { mediaMaxBytes: '', mediaMaxPixels: '', mediaFileRoots: '', key: randomUUID(), id: `wechat-${index}`, enabled: false, root: '', accountId: '', readerExecutable: '', readerSha256: '', intervalMs: '5000', timeoutMs: '180000', checkIntervalMs: '100', maxTextBytes: '65536', batchRows: '100', batchBytes: '131072' }
}

/**
 * Reports invalid source fields without altering accepted configuration.
 * @param source - staged source.
 * @param sources - sibling rows used to reject duplicate configuration names.
 * @param accounts - account authorization staged in the parent form.
 * @param bundledNative - whether the Host verified the packaged reader.
 * @returns invalid field names.
 */
export function invalidSource(
  source: SourceDraft, sources: readonly SourceDraft[], accounts: readonly string[], bundledNative = false,
): readonly SourceField[] {
  const invalid: SourceField[] = []
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(source.id) || sources.filter(row => row.id === source.id).length !== 1) invalid.push('id')
  const absolute = /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/
  if (!absolute.test(source.root)) invalid.push('root')
  const bundledReader = bundledNative && source.readerExecutable === '' && source.readerSha256 === ''
  if (!bundledReader && !absolute.test(source.readerExecutable)) invalid.push('readerExecutable')
  if (!accounts.includes(source.accountId)) invalid.push('accountId')
  if (!bundledReader && !/^[a-f0-9]{64}$/.test(source.readerSha256)) invalid.push('readerSha256')
  for (const field of ['intervalMs', 'timeoutMs', 'checkIntervalMs', 'maxTextBytes', 'batchRows', 'batchBytes'] as const) {
    const value = Number(source[field])
    if (!Number.isSafeInteger(value) || value < 1 || value > 4294967295) invalid.push(field)
  }
  if (Number(source.checkIntervalMs) > Number(source.timeoutMs)) invalid.push('checkIntervalMs')
  if (Number(source.maxTextBytes) > Number(source.batchBytes)) invalid.push('maxTextBytes')
  if (Number(source.batchRows) > 1000) invalid.push('batchRows')
  if (Number(source.batchBytes) > 131072) invalid.push('batchBytes')
  if (fileRoots(source.mediaFileRoots) === undefined) invalid.push('mediaFileRoots')
  if (source.mediaMaxBytes !== '' || source.mediaMaxPixels !== '' || source.mediaFileRoots.trim() !== '') {
    for (const [key, limit] of [['mediaMaxBytes', 268435456], ['mediaMaxPixels', 64000000]] as const) {
      const value = Number(source[key])
      if (!Number.isSafeInteger(value) || value < 1 || value > limit) invalid.push(key)
    }
  }
  return [...new Set(invalid)]
}

/**
 * Removes local row keys and converts validated limit inputs to JSON numbers.
 * @param source - validated staged row.
 * @returns the profile source fields.
 */
export function sourceValue(source: SourceDraft): SourceValue {
  const roots = fileRoots(source.mediaFileRoots)
  return { ...(source.mediaMaxBytes === '' && source.mediaMaxPixels === '' ? {} : {
    media: { max_bytes: Number(source.mediaMaxBytes), max_pixels: Number(source.mediaMaxPixels),
      ...(roots?.length ? { file_roots: roots } : {}) },
  }), id: source.id, enabled: source.enabled, root: source.root, accountId: source.accountId,
  readerExecutable: source.readerExecutable, readerSha256: source.readerSha256,
  intervalMs: Number(source.intervalMs), timeoutMs: Number(source.timeoutMs), checkIntervalMs: Number(source.checkIntervalMs),
  maxTextBytes: Number(source.maxTextBytes), batchRows: Number(source.batchRows), batchBytes: Number(source.batchBytes),
  }
}
