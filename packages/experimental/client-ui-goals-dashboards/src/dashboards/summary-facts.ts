/** Structured dashboard measurements scoped to the current viewer. */
import type { DashboardCardView } from './types.ts'

/**
 * Select measured card facts for a reviewed summary draft.
 * @param cards - authorized card projections for one dashboard.
 * @returns measurable card data without private labels on individual records.
 */
export function summaryFacts(cards: readonly DashboardCardView[]): readonly {
  readonly title: string
  readonly kind: DashboardCardView['kind']
  readonly values: unknown
}[] {
  return cards.flatMap((card) => {
    const values = observedValues(card)
    return values === undefined ? [] : [{ title: card.title, kind: card.kind, values }]
  })
}

function observedValues(card: DashboardCardView) {
  switch (card.kind) {
    case 'metric': return card.status === 'ok' && card.value !== null ? card.value : undefined
    case 'line':
    case 'bar':
    case 'pie': return card.status === 'ok' && card.points.length > 0 ? { values: card.points.map(point => card.source === 'task-status' ? { status: point.label, count: point.value } : point.value), truncated: card.truncated } : undefined
    case 'task-list': return { count: card.tasks.length, truncated: card.truncated }
    case 'burndown': return { done: card.done, remaining: card.remaining, truncated: card.truncated }
    case 'workload': return { counts: card.lanes.map(lane => lane.open), truncated: card.truncated }
    case 'workforce': return card.status === 'ok' ? card.counts : undefined
    case 'signal-radar': return card.status === 'ok' ? { count: card.stories.length, truncated: card.truncated } : undefined
    case 'agent-summary':
    case 'embedded-page': return undefined
  }
}
