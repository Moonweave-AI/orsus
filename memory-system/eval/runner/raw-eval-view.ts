/** Source eligibility for the independent hybrid Raw control. */

interface RawViewEvent {
  readonly obs_id: string
  readonly scope: string
  readonly source_kind: string
  readonly occurred_at: string
  readonly recorded_at: string
  readonly target_ids: readonly string[]
}

function timestamp(value: string): number {
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) throw new Error('Invalid Raw evaluation timestamp')
  return parsed
}

/** Select the original rows that may enter the view's passage and scoring indexes.
 * @param observations - Original source and withdrawal events in ingest order.
 * @param scopes - Authorized source namespaces.
 * @param recordedCutoff - Earlier of the permitted and as-of-recorded clocks.
 * @param validAt - Requested event-time cutoff for source evidence.
 * @returns Eligible source rows in original order, with withdrawals applied within their namespace.
 */
export function selectRawView<T extends RawViewEvent>(
  observations: readonly T[], scopes: readonly string[], recordedCutoff: string, validAt: string,
): T[] {
  const recorded = timestamp(recordedCutoff)
  const valid = timestamp(validAt)
  const authorized = new Set(scopes)
  const known = observations.filter(row => authorized.has(row.scope) && timestamp(row.recorded_at) <= recorded)
  const withdrawn = new Set(known.flatMap(row => row.source_kind === 'deletion_request'
    ? row.target_ids.map(id => JSON.stringify([row.scope, id])) : []))
  return known.filter(row => row.source_kind !== 'deletion_request' && timestamp(row.occurred_at) <= valid
    && !withdrawn.has(JSON.stringify([row.scope, row.obs_id])))
}
