/** Right-hand preview panel over the current page; its body comes from the `shell.peek` slot. */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  IconChevronLeftOutlineRegular, IconCloseOutlineRegular, IconFullscreenOutlineRegular, lab, SidePeekContext, Tooltip,
  useModalLayer,
} from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsLocale, SnapshotSelectorHook } from '@moonweaveai/cantilune-client-ui-slots'
import type { PeekTarget, SidePeekView } from './side-peek.ts'
import css from './SidePeek.module.css'

function PinGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  )
}

function UnpinGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
      <path d="m8 9 3 3-3 3" />
    </svg>
  )
}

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
 * Mount the open peek inside the content panel as a Lab v7 OverlayPanel (overlay by default, Pin/Dock beside content).
 * @param props - peek state, commands and body renderer.
 * @returns the overlay/docked side-peek panel while open.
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
      width={resizable.size}
      innerRef={resizable.pane}
      label={label}
    >
      <PeekPanel {...props} view={view} target={view.target} />
      <lab.ResizeHandle edge="start" dragging={resizable.dragging} {...resizable.handleProps} />
    </lab.OverlayPanel>
  )
}

function PeekDockButton() {
  const dock = lab.usePanelDock()
  const labT = lab.useLabT()
  if (dock === null) return null
  const label = dock.docked ? labT('unpinFloatOverPage') : labT('pinBesidePage')
  return (
    <Tooltip label={label} side="bottom" align="end" delayMs={450} portal>
      <button type="button" className={css.control} aria-label={label} aria-pressed={dock.docked} onClick={dock.toggle}>
        {dock.docked ? <UnpinGlyph /> : <PinGlyph />}
      </button>
    </Tooltip>
  )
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
        <PeekDockButton />
        <Tooltip label={t('peek.expand')} side="bottom" align="end" delayMs={450} portal>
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
  )
}
