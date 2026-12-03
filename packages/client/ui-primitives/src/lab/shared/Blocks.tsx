/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import type { LabIcon } from '../types.ts'
import { IconButton } from '../Button.tsx'
import { cx } from '../cx.ts'
import { useLabT } from './copy.ts'
import { Check as CheckMark } from '../Switch.tsx'
import css from '../lab.module.css'
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as RKE, type ReactNode } from 'react'
import { AlertTriangle, Check, Info, ChevronDown, ChevronRight, ChevronUp, Copy, Maximize2, PanelRightClose, Pin, Plus, X, XCircle, Circle } from 'lucide-react'
import { usePageFullWidth } from './Layout.tsx'
import { usePanelDock } from './Overlay.tsx'

/* ---------- Page frames ---------- */
/**
 * Content column frame, centered in the scroll area by default (`align="start"` pins left): read 720, wide 960, full = the whole area, bleed = edge to edge with no padding, work = left-aligned at the 24px frame inset (working pages such as Projects, Calendar, Org, Files). Title position rule: reading pages (read 720, wide 960) center the title with the column, so the title x is identical for every page with the same preset; working pages put the title at the frame inset. Only these two reading presets exist.
 * With `fullWidthToggle` and a `pageId`, the page's persisted Full width setting (see `usePageFullWidth`, `fullWidthEntry`) switches the column to full. The column recenters with a transition when the sidebar, a peek or a right panel changes the available width.
 * When `footer` is supplied (including `null` to reserve the split layout without showing a footer yet), the body scrolls independently and the footer stays pinned flush to the bottom of the container.
 */
export function PageFrame({ width = 'wide', align = 'center', pageId, fullWidthToggle, footer, children, className, style }: { width?: 'read' | 'wide' | 'full' | 'bleed' | 'work' | undefined; align?: 'center' | 'start' | undefined; pageId?: string | undefined; fullWidthToggle?: boolean | undefined; footer?: ReactNode | undefined; children: ReactNode; className?: string | undefined; style?: CSSProperties | undefined }) {
  const fw = usePageFullWidth(pageId)
  const w = fullWidthToggle && pageId && fw.full && width !== 'bleed' ? 'full' : width
  if (footer !== undefined) {
    return (
      <div className={cx(css.pageFrame, className)} style={style}>
        <div className={css.pageFrameBody} data-page-scroll="">
          <div className={css.pframe} data-w={w} data-align={align}>{children}</div>
        </div>
        {footer != null && <div className={css.pageFrameFooter}>{footer}</div>}
      </div>
    )
  }
  return <div className={cx(css.pframe, className)} data-w={w} data-align={align} style={style}>{children}</div>
}
/** 44px rail/column header: 16/600 title, optional count, actions on the right. */
export function RailHeader({ title, count, actions }: { title: string; count?: number | undefined; actions?: ReactNode | undefined }) {
  return <div className={css.railH}><h2 className={cx(css.tHeading, css.grow, css.trunc)}>{title}</h2>{count != null && <span className={cx(css.tCaption, css.c3, css.tnum)}>{count}</span>}{actions}</div>
}

/* ---------- Peek frame ---------- */
/** Standard peek chrome: prev/next left; open-as-page, copy link, close right. `variant="panel"` omits prev/next (details and session panels). Optional `footer` renders outside the scrollable body, pinned flush to the bottom. */
export function PeekFrame({ title, variant = 'item', onClose, onPrev, onNext, onExpand, onCopy, actions, footer, children }: { title?: string | undefined; variant?: 'item' | 'panel' | undefined; onClose?: (() => void) | undefined; onPrev?: (() => void) | undefined; onNext?: (() => void) | undefined; onExpand?: (() => void) | undefined; onCopy?: (() => void) | undefined; actions?: ReactNode | undefined; footer?: ReactNode | undefined; children: ReactNode }) {
  const t = useLabT(); const dock = usePanelDock()
  return (
    <div className={css.peek}>
      <div className={css.peekH}>
        {variant === 'item' ? <><IconButton icon={ChevronUp} label={t('previous')} kbd="K" size="xs" onClick={onPrev} /><IconButton icon={ChevronDown} label={t('next')} kbd="J" size="xs" onClick={onNext} /></> : <span className={cx(css.tUi, css.c1)}>{title}</span>}
        <span className={css.grow} />{actions}
        {dock && <IconButton icon={dock.docked ? PanelRightClose : Pin} label={dock.docked ? t('unpinFloatOverPage') : t('pinBesidePage')} size="xs" align="end" onClick={dock.toggle} />}
        {onExpand && <IconButton icon={Maximize2} label={t('openAsPage')} size="xs" align="end" onClick={onExpand} />}
        {onCopy && <IconButton icon={Copy} label={t('copyLink')} size="xs" align="end" onClick={onCopy} />}
        <IconButton icon={X} label={t('close')} kbd="Esc" size="xs" align="end" onClick={onClose} />
      </div>
      <div className={css.peekB}>{children}</div>
      {footer != null && <div className={css.peekF}>{footer}</div>}
    </div>
  )
}

/* ---------- Rows and properties ---------- */
/** Peek property list: 96px label column, 32px rows. */
export const PropertyGrid = ({ children }: { children: ReactNode }) => <div className={css.props}>{children}</div>
export const PropertyRow = ({ label, children, onClick }: { label: string; children: ReactNode; onClick?: (() => void) | undefined }) => <><span className={css.k}>{label}</span>{onClick ? <button type="button" className={css.v} onClick={onClick}>{children}</button> : <span className={css.v}>{children}</span>}</>

/** Settings row. `inline`: label and description left, control right. `stacked`: label above, control full width. `saved` shows a quiet "Saved" after a change. */
export function SettingRow({ label, desc, layout = 'inline', control, error, saved, htmlFor, leading, dimmed, reason, reasonTone = 'neutral', onClick, selected }: { reasonTone?: 'neutral' | 'warning' | 'danger' | undefined; label: ReactNode; desc?: ReactNode | undefined; layout?: 'inline' | 'stacked' | undefined; control?: ReactNode | undefined; error?: string | undefined; saved?: boolean | undefined; htmlFor?: string | undefined; leading?: ReactNode | undefined; dimmed?: boolean | undefined; reason?: ReactNode | undefined; onClick?: (() => void) | undefined; selected?: boolean | undefined }) {
  const t = useLabT()
  const key = (e: RKE) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onClick?.() } }
  return (
    <div className={css.srow} data-layout={layout} data-dim={dimmed || undefined} data-click={onClick ? true : undefined} data-s={selected ? 'selected' : undefined} data-lead={leading ? true : undefined}
      {...(onClick ? { role: 'button', tabIndex: 0, onClick: (e: React.MouseEvent) => { if (!(e.target as HTMLElement).closest('button,input,select,[role="switch"],[role="combobox"],a')) onClick() }, onKeyDown: key } : {})}>
      {leading && <span className={css.srowLead}>{leading}</span>}
      <div className={css.srowL}><label htmlFor={htmlFor} className={cx(css.tUi, css.c1)}>{label}</label>{desc && <div className={cx(css.tCaption, css.c3)}>{desc}</div>}{reason && <div className={cx(css.tCaption, css.srowReason)} data-tone={reasonTone}>{reasonTone === 'danger' ? <XCircle size={12} /> : reasonTone === 'warning' ? <AlertTriangle size={12} /> : <Info size={12} />}{reason}</div>}</div>
      {control != null && <div className={css.srowC}>{control}{saved && <span className={cx(css.saved, css.tCaption)}><Check size={12} />{t('saved')}</span>}</div>}
      {error && <div className={cx(css.hint, css.srowE)} data-e="true"><XCircle size={12} />{error}</div>}
    </div>
  )
}

/** Row with slots. Rows are `div role=listitem` so `actions` may hold buttons; Enter/Space activates. `check` adds a hover-select checkbox that replaces the `leading` art on row hover (always visible once any row is checked); `badges` are trailing chips before the meta text. */
export function ListRow({ leading, title, subtitle, meta, badges, trailing, actions, selected, unread, dense, active, onClick, disabled, check }: { badges?: ReactNode | undefined; check?: { checked: boolean; anyChecked?: boolean | undefined; onChange: () => void; label?: string | undefined } | undefined; leading?: ReactNode | undefined; title: ReactNode; subtitle?: ReactNode | undefined; meta?: ReactNode | undefined; trailing?: ReactNode | undefined; actions?: ReactNode | undefined; selected?: boolean | undefined; unread?: boolean | undefined; dense?: boolean | undefined; active?: boolean | undefined; onClick?: (() => void) | undefined; disabled?: boolean | undefined }) {
  const t = useLabT()
  const two = !!subtitle
  const key = (e: RKE) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onClick?.() } }
  return (
    <div role="listitem" tabIndex={disabled ? -1 : 0} className={css.lrow} data-two={two || undefined} data-dense={dense && !two} data-unread={unread || undefined} data-s={selected ? 'selected' : disabled ? 'disabled' : active ? 'hover' : undefined} style={{ minHeight: two ? 56 : undefined, paddingLeft: unread ? 20 : undefined }} onClick={onClick} onKeyDown={key}>
      {check ? <span className={css.lrowLead} data-checked={check.checked || undefined} data-any={check.anyChecked || undefined}>{leading && <span className={css.lrowArt}>{leading}</span>}<button type="button" role="checkbox" aria-checked={check.checked} aria-label={check.label ?? t('selectRow')} className={css.lrowChk} onClick={(e) => { e.stopPropagation(); check.onChange() }}><CheckMark on={check.checked} /></button></span> : leading}
      <div className={cx(css.grow, css.col)} style={{ minWidth: 0 }}><span className={cx(css.tUi, css.c1, css.trunc)} style={{ fontWeight: unread ? 600 : 500 }}>{title}</span>{subtitle && <span className={cx(css.tUiReg, css.c3, css.trunc)}>{subtitle}</span>}</div>
      {badges && <span className={css.lrowBadges}>{badges}</span>}
      {actions && <span className={css.acts}>{actions}</span>}
      {meta && <span className={cx(css.tCaption, css.c3, css.tnum, css.lrowMeta)}>{meta}</span>}
      {trailing}
    </div>
  )
}

/** Collapsible group. */
export function Disclosure({ summary, count, defaultOpen = false, children }: { summary: ReactNode; count?: number | undefined; defaultOpen?: boolean | undefined; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={css.disc} data-open={open}>
      <button type="button" className={css.discH} aria-expanded={open} onClick={() =>{  setOpen(!open) }}><ChevronRight size={14} className={css.discIc} />{summary}{count != null && <span className={cx(css.tCaption, css.c3, css.tnum)}>{count}</span>}</button>
      <div className={css.collapse} data-open={open} {...(open ? {} : { inert: '' } as object)}><div className={css.collapseIn}><div className={css.discB}>{children}</div></div></div>
    </div>
  )
}

/** Status text with an icon: always on, unset, failed, ok. Not a button unless onClick is given. */
export function StatusChip({ tone = 'neutral', icon, children, onClick }: { tone?: 'neutral' | 'on' | 'warning' | 'danger' | 'ok' | 'unset' | undefined; icon?: LabIcon | undefined; children: ReactNode; onClick?: (() => void) | undefined }) {
  const Ic = icon ?? (tone === 'on' || tone === 'ok' ? Check : tone === 'danger' ? XCircle : tone === 'unset' ? Plus : Circle)
  const El = onClick ? 'button' : 'span'
  return <El className={css.schip} data-tone={tone} onClick={onClick} {...(onClick ? { type: 'button' } : {})}><Ic size={12} strokeWidth={1.75} />{children}</El>
}

/** Footer hint bar. Esc may only be listed for non-destructive meanings (close, clear); a destructive hint with Esc is dropped and logged. */
export function KeyHintBar({ hints }: { hints: { keys: string[]; label: string; destructive?: boolean | undefined }[] }) {
  const ok = hints.filter((h) => { if (h.destructive && h.keys.includes('Esc')) { console.error('KeyHintBar: Esc must not carry a destructive action:', h.label); return false } return true })
  return <div className={css.hintbar}>{ok.map(h => <span key={h.label}>{h.keys.map(k => <span className={css.kbd} key={k}>{k}</span>)}{h.label}</span>)}</div>
}

/* ---------- Keyboard list ---------- */
/** J/K or arrows move, Home/End jump, Enter opens, X toggles; ignored inside inputs. Esc is deliberately unbound. */
export function useKeyboardList({ count, onOpen, onToggle, onKey, initial = 0 }: { count: number; onOpen?: ((i: number) => void) | undefined; onToggle?: ((i: number) => void) | undefined; onKey?: ((key: string, i: number) => boolean | void) | undefined; initial?: number | undefined }) {
  const [index, setIndex] = useState(initial)
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() =>{  setIndex(i => Math.min(i, Math.max(0, count - 1))) }, [count])
  const onKeyDown = (e: RKE) => {
    const el = e.target as HTMLElement
    if (el.closest('input,textarea,select,[contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return
    const k = e.key; const move = (n: number) => { e.preventDefault(); setIndex(Math.max(0, Math.min(count - 1, n))) }
    if (k === 'j' || k === 'ArrowDown') move(index + 1); else if (k === 'k' || k === 'ArrowUp') move(index - 1)
    else if (k === 'Home') move(0); else if (k === 'End') move(count - 1)
    else if (k === 'Enter' && onOpen) { e.preventDefault(); onOpen(index) } else if (k === 'x' && onToggle) { e.preventDefault(); onToggle(index) }
    else if (onKey?.(k, index)) e.preventDefault()
  }
  return { index, setIndex, containerProps: { tabIndex: 0, onKeyDown, ref: ref as React.RefObject<never> }, itemProps: (i: number) => ({ 'data-active': i === index || undefined, 'aria-selected': i === index, onClick: () =>{  setIndex(i) } }) }
}
