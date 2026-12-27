/** Reconcile partial review reads without dropping rows from other accounts. */
import type { ReviewGroup, ReviewList, ReviewNotice } from '@moonweaveai/orsus-experimental-code-review/types'
import { keyId } from './route.ts'

const ORDER: Record<ReviewGroup, number> = { 'needs-you': 0, yours: 1, team: 2 }

function identity(data: ReviewList, id: string): string | undefined {
  const source = data.providers.find(provider => provider.id === id)
  return source === undefined ? undefined : JSON.stringify([id, source.kind, source.source, source.account])
}

/**
 * Identify a failure independently of provider response order and the UI language.
 * @param data - accounts for this read.
 * @param notice - the provider's diagnostic.
 * @returns the dismissal key, scoped to the account and reason.
 */
export function issueKey(data: ReviewList, notice: ReviewNotice): string {
  const reasons = notice.details?.map(detail => JSON.stringify([detail.step, detail.repository, detail.problem])).sort()
  return JSON.stringify([identity(data, notice.provider), notice.provider, notice.source, notice.problem, reasons ?? notice.message.en])
}

/**
 * Merge reads of the same search. Failed providers keep their last rows until recovery or disconnection.
 * @param prior - previous page, if it belongs to this search.
 * @param next - most recent answer, including the current account list.
 * @param append - keep the pages already read.
 * @param target - single source being retried in an all-sources view.
 * @returns unique rows in group order and notices for the sources still connected.
 */
export function mergeList(prior: ReviewList | undefined, next: ReviewList, append: boolean, target?: string): ReviewList {
  if (prior === undefined) return next
  const unchanged = (id: string): boolean => {
    const current = identity(next, id)
    return current !== undefined && identity(prior, id) === current
  }
  const notices = target === undefined ? next.notices : [
    ...prior.notices.filter(row => row.provider !== target && unchanged(row.provider)),
    ...next.notices,
  ]
  const failed = new Set(notices.map(row => row.provider))
  const keep = prior.items.filter(({ key }) => unchanged(key.provider)
    && (append || (target !== undefined && target !== key.provider) || failed.has(key.provider)))
  const rows = new Map(keep.map(row => [keyId(row.key), row]))
  for (const row of next.items) rows.set(keyId(row.key), row)
  const items = [...rows.values()].sort((a, b) => ORDER[a.group] - ORDER[b.group] || b.updatedAt - a.updatedAt)
  const totals = { 'needs-you': 0, yours: 0, team: 0 }
  for (const row of items) totals[row.group]++
  for (const group of Object.keys(totals) as ReviewGroup[]) {
    const others = target === undefined ? 0 : keep.filter(row => row.group === group && row.key.provider !== target).length
    totals[group] = Math.max(totals[group], next.totals[group] + others)
  }
  return { ...next, items, totals, notices }
}
