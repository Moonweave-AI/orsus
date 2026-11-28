/** Legend of the node kinds the chart or graph currently shows. */

import type { ReactNode } from 'react'
import { graphKinds, type OrgGraph } from './graph-model.ts'
import type { OrgTranslate } from './locales.ts'
import css from './OrgGraph.module.css'

/**
 * List only the kinds present among the visible nodes, each with its count.
 * @param props - visible graph and translation.
 * @returns the legend, or nothing when no node is visible.
 */
export function OrgLegend({ graph, t }: { readonly graph: OrgGraph; readonly t: OrgTranslate }): ReactNode {
  const present = graphKinds.map(kind => ({ kind, count: graph.nodes.filter(node => node.kind === kind).length }))
    .filter(entry => entry.count > 0)
  return <ul className={css.legend} aria-label={t('graph.legend')}>
    {present.map(({ kind, count }) => <li key={kind}>
      <svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden="true"><circle className={css.mark} data-kind={kind} r="5" /></svg>
      <span>{t(`graph.kind.${kind}`)} {count}</span>
    </li>)}
  </ul>
}
