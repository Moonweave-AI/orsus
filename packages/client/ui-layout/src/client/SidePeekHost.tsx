/** Right-hand preview panel over the current page; its body comes from the `shell.peek` slot. */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  IconChevronLeftOutlineRegular, IconCloseOutlineRegular, lab, SidePeekContext, useModalLayer,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { PeekTarget, SidePeekView } from './side-peek.ts'
import css from './SidePeek.module.css'

/** Peek state, its commands, and the keyed body renderer. */
export interface SidePeekHostProps {
  readonly useSidePeek: SnapshotSelectorHook<SidePeekView>
  /** Return to the previous entity. @returns false when an inner sheet refused. */
  readonly backPeek: () => boolean
  /** Close the peek. @returns false when an inner sheet refused. */
  readonly closePeek: () => boolean
  /** Optional retained full-page expand callback (header button removed by drawer chrome policy). */
  readonly expandPeek?: (() => Promise<void>) | undefined
  /** Register an inner sheet. @param requestClose - its dismissal. @returns the disposer. */
  readonly guardPeek: (requestClose: () => boolean) => () => void
  /** Render the owner's body. @param target - the shown entity. @returns its slot output. */
  readonly renderPeek: (target: PeekTarget) => ReactNode
  /** Optional extra header actions rendered before the close button. */
  readonly actions?: ReactNode | ((target: PeekTarget) => ReactNode) | undefined
  readonly trailText: PropsLocale<'shortcuts.layout'>['t']
}

/**
 * Mount the open peek inside the content panel as a resizable right-hand overlay drawer.
 * @param props - peek state, commands, optional header actions, and body renderer.
 * @returns the overlay side-peek panel while open.
 */
export function SidePeekHost(props: SidePeekHostProps) {
  const view = props.useSidePeek(state => state)
  const resizable = lab.useResizable({ id: 'peek', initial: 440, min: 320, max: 760, edge: 'start', maxRatio: 0.5 })
  if (view.target === undefined) return null
  const label = view.crumbs.at(-1)?.label ?? props.trailText('peek.label')
  return (
    <lab.OverlayPanel
      open
      onClose={props.closePeek}
      dockKey={`peek.${view.target.kind}`}
      defaultDocked={false}
      width={resizable.size}
      innerRef={resizable.pane}
      label={label}
    >
      <PeekPanel {...props} view={view} target={view.target} />
      <lab.ResizeHandle edge="start" dragging={resizable.dragging} {...resizable.handleProps} />
    </lab.OverlayPanel>
  )
}

function PeekPanel({ view, target, backPeek, closePeek, guardPeek, renderPeek, actions, trailText: t }:
  SidePeekHostProps & { readonly view: SidePeekView; readonly target: PeekTarget }) {
  const panel = useRef<HTMLDivElement>(null)
  // The body renders once its element exists, so the peek's modal layer registers beneath any layer inside it.
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  useModalLayer(panel, true, closePeek)
  const environment = useMemo(() => ({ body, guard: guardPeek }), [body, guardPeek])
  const headerActions = typeof actions === 'function' ? actions(target) : actions
  return (
    <div ref={panel} tabIndex={-1} className={css.panel} role="dialog"
      aria-label={view.crumbs.at(-1)?.label ?? t('peek.label')}>
      <div className={css.header}>
        {view.depth > 1 && (
          <button type="button" className={css.control} onClick={backPeek}>
            <IconChevronLeftOutlineRegular size={14} />{t('trail.back')}
          </button>
        )}
        <ol className={css.crumbs} aria-label={t('breadcrumbs.label')}>
          {view.crumbs.map((crumb, index) => (
            <li key={crumb.id} className={css.crumb}
              aria-current={index === view.crumbs.length - 1 ? 'page' : undefined}>{crumb.label}</li>
          ))}
        </ol>
        {headerActions}
        <button type="button" data-modal-autofocus className={css.control} aria-label={t('peek.close')} onClick={closePeek}>
          <IconCloseOutlineRegular size={14} />
        </button>
      </div>
      <div className={css.stage}>
        <SidePeekContext.Provider value={environment}>
          <div ref={setBody} className={css.cover} />
          <div key={view.occurrence} className={css.body}>
            {body !== null && renderPeek(target)}
          </div>
        </SidePeekContext.Provider>
      </div>
    </div>
  )
}
