/** Settings frame primitives (P37): group header with inline saved mark, inset rows, autosave helper. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconAlertCircle, IconCheck, cx } from '../../ds/index.ts'
import { useT } from '../../i18n/index.ts'
import { errorCode } from '../../store/domains/entry.ts'
import css from './settings.module.css'

export type SaveState = { status: 'idle' | 'saved' | 'failed'; error?: string; retry?: () => void }
/** Runs a save and exposes the inline "Saved" or "Not saved · Retry" state for a group (cleared after 1.4s). */
export function useAutosave(): [SaveState, (fn: () => Promise<unknown>) => void] {
  const [state, setState] = useState<SaveState>({ status: 'idle' })
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { clearTimeout(timer.current) }, [])
  const run = useCallback((fn: () => Promise<unknown>) => {
    fn().then(() => { setState({ status: 'saved' }); clearTimeout(timer.current); timer.current = setTimeout(() => { setState({ status: 'idle' }) }, 1400) })
      .catch((e: unknown) => { setState({ status: 'failed', error: errorCode(e), retry: () => { run(fn) } }) })
  }, [])
  return [state, run]
}

export function Group({ title, desc, save, actions, children }: { title: string; desc?: string; save?: SaveState | undefined; actions?: ReactNode; children: ReactNode }) {
  const t = useT()
  return (
    <section className={css.group}>
      <div className={css.groupHead}>
        <div>{title !== '' && <h2>{title}</h2>}{desc && <p>{desc}</p>}</div>
        <div aria-live="polite">
          {save?.status === 'saved' && <span className={css.saved}><IconCheck size={12} />{t('settings.saved')}</span>}
          {save?.status === 'failed' && <span className={css.failed}><IconAlertCircle size={14} />{save.error === 'offline' ? t('settings.offlineSave') : t('settings.saveFailed')}<Button size="sm" variant="ghost" onClick={save.retry}>{t('settings.retry')}</Button></span>}
          {actions}
        </div>
      </div>
      {children}
    </section>
  )
}
export function Rows({ children, className }: { children: ReactNode; className?: string }) { return <div className={cx(css.rows, className)}>{children}</div> }
export function Row({ label, desc, children, stack, id }: { label: string; desc?: string | undefined; children?: ReactNode; stack?: boolean; id?: string }) {
  return (
    <div className={cx(css.row, stack && css.stack)} role="group" aria-labelledby={id}>
      <div className={css.rowText}><span className={css.rowLabel} id={id}>{label}</span>{desc && <span className={css.rowDesc}>{desc}</span>}</div>
      {children !== undefined && <div className={css.control}>{children}</div>}
    </div>
  )
}
