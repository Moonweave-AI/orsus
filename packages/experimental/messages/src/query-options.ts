/** Validated model-facing chronological query options. */
import { MessageError } from './errors.ts'

/** Live query direction, inclusive UTC bounds, and an opaque continuation. */
export interface QueryOptions {
  order: 'asc' | 'desc'
  after?: string | undefined
  before?: string | undefined
  cursor?: string | undefined
}

/**
 * Validate pagination before the native process or synthetic store receives it.
 * @param params - untrusted tool arguments.
 * @returns normalized UTC bounds and explicit direction.
 */
export function queryOptions(params: Record<string, unknown>): QueryOptions {
  const order = params.order ?? 'asc'
  if (order !== 'asc' && order !== 'desc') throw new MessageError('invalid_argument', 'order must be asc or desc.')
  const bound = (name: 'after' | 'before') => {
    const value = params[name]
    if (value === undefined) return undefined
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) || !Number.isFinite(Date.parse(value))) {
      throw new MessageError('invalid_argument', `${name} must be a UTC ISO timestamp.`)
    }
    return new Date(value).toISOString().replace('.000Z', 'Z')
  }
  const after = bound('after'); const before = bound('before')
  if (after !== undefined && before !== undefined && Date.parse(after) > Date.parse(before)) throw new MessageError('invalid_argument', 'after must not be later than before.')
  const cursor = params.cursor
  if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 8192)) throw new MessageError('invalid_argument', 'cursor must be the returned nextCursor.')
  return { order, after, before, cursor }
}
