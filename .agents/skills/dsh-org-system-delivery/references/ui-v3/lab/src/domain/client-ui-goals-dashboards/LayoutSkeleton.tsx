/** Loading placeholder that mirrors a screen's layout: a KPI band, then bento blocks or list rows. Lands in `client-ui-goals-dashboards`. */
import { BentoCell, BentoGrid } from '../../ds/index.ts'
import kb from './KpiBand.module.css'
import css from './LayoutSkeleton.module.css'

/** @param props.blocks - spans of the blocks under the KPI band (default two wide cards and one narrow). @param props.rows - list rows to show instead of blocks. */
export function LayoutSkeleton({ blocks = [3, 1], rows = 0, kpis = 4 }: { blocks?: (1 | 2 | 3 | 4)[]; rows?: number; kpis?: number }) {
  return (
    <div className={css.root} aria-busy="true" aria-live="polite">
      {kpis > 0 && <BentoGrid className={kb.band ?? ''}>{Array.from({ length: kpis }, (_, i) => <BentoCell key={i} bare><div className={css.kpi}><i className={css.l} /><i className={css.v} /><i className={css.s} /></div></BentoCell>)}</BentoGrid>}
      {rows > 0 ? (
        <div className={css.list}>{Array.from({ length: rows }, (_, i) => <div key={i} className={css.row}><i className={css.dot} /><div><i className={css.l} /><i className={css.s} /></div></div>)}</div>
      ) : (
        <BentoGrid>{blocks.map((b, i) => <BentoCell key={i} bare span={b}><div className={css.block}><i className={css.l} /><i className={css.chart} /></div></BentoCell>)}</BentoGrid>
      )}
    </div>
  )
}
