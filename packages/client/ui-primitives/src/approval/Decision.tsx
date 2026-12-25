/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import { Button } from '../Button.tsx'
import { Avatar } from '../ds/Avatar.tsx'
import { I } from '../kit/Icon.tsx'
import { cx } from '../kit/cx.ts'
import { useLabT } from '../kit/shared/copy.ts'
import css from '../kit/kit.module.css'
import { useState } from 'react'
import { Check, ShieldAlert, Undo2 } from 'lucide-react'

export interface DecisionItem { id: string; agent: string; question: string; detail?: string | undefined; options: { id: string; label: string; recommended?: boolean | undefined }[] }
/** Inbox decision tray. Answering folds the row to one line (with Undo) and activates the next. Number keys pick an option on the active row; J/K change the active row. Esc is deliberately unbound: nothing here is decided by Esc. */
export function DecisionCard({ items, onResolve, onUndo, title }: { items: DecisionItem[]; onResolve?: ((id: string, option: string) => void) | undefined; onUndo?: ((id: string) => void) | undefined; title?: ((pending: number) => string) | undefined }) {
  const t = useLabT()
  const [done, setDone] = useState<Record<string, string>>({})
  const [active, setActive] = useState(0)
  const pending = items.filter(i => !done[i.id])
  const act = pending[Math.min(active, pending.length - 1)]
  const answer = (id: string, o: string) => { setDone(d => ({ ...d, [id]: o })); onResolve?.(id, o); setActive(0) }
  const key = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input,textarea') || !act) return
    const n = Number(e.key)
    if (n >= 1 && n <= act.options.length) { e.preventDefault(); answer(act.id, act.options[n - 1]!.label) }
    else if (e.key === 'j') setActive(a => Math.min(a + 1, pending.length - 1)); else if (e.key === 'k') setActive(a => Math.max(a - 1, 0))
  }
  return (
    <div className={css.dec} tabIndex={0} onKeyDown={key} aria-label={t('decisions')}>
      <div className={css.decH}><I icon={ShieldAlert} />{title ? title(pending.length) : pending.length ? t('needYourInput', { length: pending.length }) : t('allCaughtUp')}<span className={css.grow} /><span className={cx(css.tCaption, css.c3)}>{t('kbdNav')}</span></div>
      {items.map(r => done[r.id] ? (
        <div key={r.id} className={cx(css.decRow, css.decFold)}><Check size={14} style={{ color: 'var(--dsw-success-fg)' }} /><span className={cx(css.tUiReg, css.c3, css.grow, css.trunc)}>{r.question} · {done[r.id]}</span><Button size="xs" variant="ghost" icon={<Undo2 size={14} strokeWidth={1.5} />} onClick={() => { setDone(({ [r.id]: _x, ...rest }) => rest); onUndo?.(r.id) }}>{t('undo')}</Button></div>
      ) : (
        <div key={r.id} className={css.decRow} data-active={act?.id === r.id}>
          <div className={cx(css.row, css.gap2)}><Avatar kind="agent" name={r.agent} size={20} /><span className={cx(css.tCaption, css.c3)}>{r.agent}</span></div>
          <div className={css.col}><span className={cx(css.tUi, css.c1)} style={{ fontSize: 14, lineHeight: '22px' }}>{r.question}</span>{r.detail && <span className={cx(css.tUiReg, css.c3)}>{r.detail}</span>}</div>
          <div className={css.opts}>{r.options.map((o, k) => <Button key={o.id} size="sm" variant={o.recommended ? 'primary' : 'secondary'} className={css.opt} data-rec={o.recommended} onClick={() =>{  answer(r.id, o.label) }}><span className={css.n}>{k + 1}</span>{o.label}</Button>)}</div>
        </div>
      ))}
    </div>
  )
}
