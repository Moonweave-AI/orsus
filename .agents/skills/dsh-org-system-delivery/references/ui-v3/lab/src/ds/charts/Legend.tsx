/** Clickable legend chips that toggle series. */
import { useT } from '../../i18n/index.ts'
import { cx } from '../cx.ts'
import css from './charts.module.css'

/** One legend entry. */
export interface LegendItem { id: string; label: string; color: string; dashed?: boolean | undefined; value?: string | undefined }

/**
 * Legend of series chips. Chips are toggle buttons (`aria-pressed`) when `onToggle` is given; hidden series render muted with a struck swatch.
 * @param props.items - entries. @param props.hidden - ids currently hidden. @param props.onToggle - called with the clicked id.
 */
export function Legend({ items, hidden, onToggle, className, align = 'start' }: { items: readonly LegendItem[]; hidden?: ReadonlySet<string> | undefined; onToggle?: ((id: string) => void) | undefined; className?: string | undefined; align?: 'start' | 'center' | 'end' }) {
  const t = useT()
  return (
    <ul className={cx(css.root, css.legend, css[`la_${align}`], className)}>
      {items.map((it) => {
        const off = hidden?.has(it.id) === true
        const body = (
          <>
            <i className={cx(css.swatch, it.dashed === true && css.swatchDashed)} style={{ '--c': it.color } as React.CSSProperties} />
            <span>{it.label}</span>
            {it.value !== undefined && <b>{it.value}</b>}
          </>
        )
        return (
          <li key={it.id}>
            {onToggle === undefined
              ? <span className={cx(css.chip, off && css.chipOff)}>{body}</span>
              : <button type="button" className={cx(css.chip, css.chipBtn, off && css.chipOff)} aria-pressed={!off} title={t('charts.toggle', { label: it.label })} onClick={() => { onToggle(it.id) }}>{body}</button>}
          </li>
        )
      })}
    </ul>
  )
}
