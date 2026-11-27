/** Remote result helper shared by the organization client specs. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}
