/** Right-hand preview panel over the current page; its body comes from the `shell.peek` slot. */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  IconChevronLeftOutlineRegular, IconCloseOutlineRegular, IconFullscreenOutlineRegular, SidePeekContext, Tooltip,
  useModalLayer,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsLocale, SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import type { PeekTarget, SidePeekView } from './side-peek.ts'
import css from './SidePeek.module.css'

/** Peek state, its commands, and the keyed body renderer. */
export interface SidePeekHostProps {
  readonly useSidePeek: SnapshotSelectorHook<SidePeekView>
  /** Return to the previous entity. @returns false when an inner sheet refused. */
  readonly backPeek: () => boolean
  /** Close the peek. @returns false when an inner sheet refused. */
  readonly closePeek: () => boolean
  /** Open the shown entity as a full page. @returns completion of the owner's command. */
  readonly expandPeek: () => Promise<void>
  /** Register an inner sheet. @param requestClose - its dismissal. @returns the disposer. */
  readonly guardPeek: (requestClose: () => boolean) => () => void
  /** Render the owner's body. @param target - the shown entity. @returns its slot output. */
  readonly renderPeek: (target: PeekTarget) => ReactNode
  readonly trailText: PropsLocale<'shortcuts.layout'>['t']
}

/**
 * Mount the open peek beside `#root`, above the page and below modal dialogs.
 * @param props - peek state, commands and body renderer.
 * @returns the portaled panel while open.
 */
export function SidePeekHost(props: SidePeekHostProps) {
  const view = props.useSidePeek(state => state)
  return view.target === undefined ? null : createPortal(<PeekPanel {...props} view={view} target={view.target} />, document.body)
}

function PeekPanel({ view, target, backPeek, closePeek, expandPeek, guardPeek, renderPeek, trailText: t }:
  SidePeekHostProps & { readonly view: SidePeekView; readonly target: PeekTarget }) {
  const panel = useRef<HTMLDivElement>(null)
  // The body renders once its element exists, so the peek's modal layer registers beneath any layer inside it.
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  const [failed, setFailed] = useState<PeekTarget>()
  useModalLayer(panel, true, closePeek)
  const environment = useMemo(() => ({ body, guard: guardPeek }), [body, guardPeek])
  const expand = async (): Promise<void> => {
    setFailed(undefined)
    try {
      await expandPeek()
    } catch (_error: unknown) {
      // The owner's full-page command failed; the peek stays open and reports it.
      setFailed(target)
    }
  }
  return (
    <div className={css.root} role="presentation">
      <div className={css.scrim} aria-hidden="true" onClick={closePeek} />
      <div ref={panel} tabIndex={-1} className={css.panel} role="dialog" aria-modal="true"
        aria-label={view.crumbs.at(-1)?.label ?? t('peek.label')}>
        <div className={css.header}>
          {view.depth > 1 && (
            <button type="button" className={css.control} onClick={backPeek}>
              <IconChevronLeftOutlineRegular size={14} />{t('trail.back')}
            </button>
          )}
          <ol className={css.crumbs} aria-label={t('breadcrumbs.label')}>
            {view.crumbs.map((crumb, index) => (
              <li key={crumb.id} className={css.crumb} title={crumb.label}
                aria-current={index === view.crumbs.length - 1 ? 'page' : undefined}>{crumb.label}</li>
            ))}
          </ol>
          <Tooltip label={t('peek.expand')} portal>
            <button type="button" className={css.control} aria-label={t('peek.expand')} onClick={() => { void expand() }}>
              <IconFullscreenOutlineRegular size={14} />
            </button>
          </Tooltip>
          {/* Initial focus lands on Close: focusing Expand raises its tooltip over this button. */}
          <button type="button" data-modal-autofocus className={css.control} aria-label={t('peek.close')} onClick={closePeek}>
            <IconCloseOutlineRegular size={14} />
          </button>
        </div>
        {failed === target && <p className={css.failure} role="alert">{t('peek.expandFailed')}</p>}
        <div className={css.stage}>
          <SidePeekContext.Provider value={environment}>
            <div ref={setBody} className={css.cover} />
            <div key={view.occurrence} className={css.body}>
              {body !== null && renderPeek(target)}
            </div>
          </SidePeekContext.Provider>
        </div>
      </div>
    </div>
  )
}
