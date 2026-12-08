/* oxlint-disable @stylistic/max-len, @stylistic/member-delimiter-style, eslint/no-unused-expressions, typescript/no-non-null-assertion -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import type { LabIcon } from '../types.ts'
import { I } from '../Icon.tsx'
import { cx } from '../cx.ts'
import { useLabT } from './copy.ts'
import css from '../lab.module.css'
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { Check, ChevronDown, ChevronRight, Loader2, Search } from 'lucide-react'
import { Popover } from './Popover.tsx'
import type { Opt } from './SelectMenu.tsx'

/* ---------- Menu and ContextMenu ---------- */
export type MenuEntry =
  | { type?: 'item' | undefined; id: string; label: string; icon?: LabIcon | undefined; shortcut?: string | undefined; danger?: boolean | undefined; disabled?: boolean | undefined; checked?: boolean | undefined; onSelect?: (() => void) | undefined }
  | { type: 'submenu'; id: string; label: string; icon?: LabIcon | undefined; items: MenuEntry[]; disabled?: boolean | undefined }
  | { type: 'label'; label: string } | { type: 'sep' }

function MenuList({ items, onDone }: { items: MenuEntry[]; onDone: () => void }) {
  const [sub, setSub] = useState<string | null>(null)
  return <>{items.map((m, i) => {
    if (m.type === 'sep') return <div key={`s${i}`} className={css.menuSep} role="separator" />
    if (m.type === 'label') return <div key={`l${i}`} className={css.menuLabel} role="presentation">{m.label}</div>
    if (m.type === 'submenu') {
      return (
        <div key={m.id} className={css.menuSub} onMouseEnter={() =>{  setSub(m.id) }} onMouseLeave={() =>{  setSub(null) }} onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); setSub(m.id); requestAnimationFrame(() => (e.currentTarget.querySelector<HTMLElement>('[data-menu-subpop] [role="menuitem"]'))?.focus()) } else if (e.key === 'ArrowLeft' && sub === m.id) { e.preventDefault(); e.stopPropagation(); setSub(null); (e.currentTarget.firstElementChild as HTMLElement | null)?.focus() } }}>
          <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="menu" aria-expanded={sub === m.id} data-s={m.disabled ? 'disabled' : undefined} className={css.menuItem} onClick={(e) => { e.stopPropagation(); setSub(m.id) }}>{m.icon && <I icon={m.icon} size={14} />}<span className={css.grow}>{m.label}</span><ChevronRight size={14} /></button>
          {sub === m.id && <div data-menu-subpop="" className={cx(css.pop, css.menuSubpop)} role="menu"><MenuList items={m.items} onDone={onDone} /></div>}
        </div>
      )
    }
    return (
      <button key={m.id} type="button" role="menuitem" tabIndex={-1} className={css.menuItem} data-danger={m.danger || undefined} data-s={m.disabled ? 'disabled' : undefined} onClick={(e) => { e.stopPropagation(); m.onSelect?.(); onDone() }}>
        {m.icon ? <I icon={m.icon} size={14} /> : m.checked != null ? <span style={{ width: 14 }}>{m.checked && <Check size={14} />}</span> : null}<span className={cx(css.grow, css.trunc)}>{m.label}</span>{m.shortcut && <span className={css.sc}><kbd className={css.kbd}>{m.shortcut}</kbd></span>}
      </button>
    )
  })}</>
}

/**
 * Menu with sections (`label`, `sep`), shortcuts, destructive items, checked items and submenus (hover or ArrowRight opens, ArrowLeft closes). `trigger` can render any element: spread `ref`, `onClick` and `aria-*` onto it.
 */
export function Menu({ trigger, items, align, width = 220, label, numberKeys }: { trigger: (p: { ref: RefObject<HTMLButtonElement>; onClick: (event?: ReactMouseEvent) => void; open: boolean; 'aria-haspopup': 'menu'; 'aria-expanded': boolean }) => ReactNode; items: MenuEntry[]; align?: 'start' | 'end' | undefined; width?: number | undefined; label?: string | undefined; numberKeys?: boolean | undefined }) {
  const ref = useRef<HTMLButtonElement>(null); const [open, setOpen] = useState(false)
  return <>
    {trigger({ ref: ref, onClick: (event) =>{ event?.stopPropagation(); setOpen(o => !o) }, open, 'aria-haspopup': 'menu', 'aria-expanded': open })}
    <Popover anchor={ref} open={open} onClose={() =>{  setOpen(false) }} align={align} width={width} label={label} numberKeys={numberKeys}><MenuList items={items} onDone={() =>{  setOpen(false) }} /></Popover>
  </>
}

/** Right-click (and Shift+F10 / the context-menu key) menu for the wrapped area. Items are built lazily so they can depend on the target. */
export function ContextMenu({ items, children, width = 220 }: { items: MenuEntry[] | ((target: HTMLElement) => MenuEntry[]); children: ReactNode; width?: number | undefined }) {
  const [at, setAt] = useState<{ x: number; y: number; list: MenuEntry[] } | null>(null)
  const anchor = useRef<HTMLSpanElement>(null)
  const resolve = (el: HTMLElement) => (typeof items === 'function' ? items(el) : items)
  return (
    <div style={{ display: 'contents' }}
      onContextMenu={(e) => { e.preventDefault(); setAt({ x: e.clientX, y: e.clientY, list: resolve(e.target as HTMLElement) }) }}
      onKeyDown={(e) => { if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); const r = (e.target as HTMLElement).getBoundingClientRect(); setAt({ x: r.left + 8, y: r.bottom, list: resolve(e.target as HTMLElement) }) } }}>
      {children}
      {at && <span ref={anchor} style={{ position: 'fixed', left: at.x, top: at.y, width: 0, height: 0 }} />}
      <Popover anchor={anchor} open={!!at} onClose={() =>{  setAt(null) }} width={width}>{at && <MenuList items={at.list} onDone={() =>{  setAt(null) }} />}</Popover>
    </div>
  )
}

/* ---------- Picker (single or multi select, search, async, custom trigger) ---------- */
/**
 * Option picker for filters and fields. `multiple` shows checkbox rows and stays open; single mode closes on pick. `searchable` filters `options` locally; `loadOptions(query)` replaces local filtering with debounced async search-as-you-type (loading and empty states, stale responses dropped).
 * Options use `Opt` (sub-line, leading art, groups, mono, disabled with reason). `trigger` renders any element; otherwise a select-style button with a summary (`summary(selected)` or "N selected") is used. `width`/`matchWidth` size the popover.
 */
export function Picker<T extends string>({ value, onChange, options, multiple, searchable, loadOptions, placeholder, searchPlaceholder, summary, trigger, matchWidth = true, width, size, ariaLabel, emptyLabel, footer, clearLabel, disabled, createSlot, onQuery }: { /** Disables opening (read-only property). */ disabled?: boolean | undefined; /** Renders a create row below the list for the typed query, for example a "Create 'x'" button; call `close` after creating. Shown only when the query is non-empty. */ createSlot?: ((q: string, close: () => void) => ReactNode) | undefined; /** Called whenever the typed query changes. */ onQuery?: ((q: string) => void) | undefined
  value: T[]
  onChange: (v: T[]) => void
  options: Opt<T>[]
  multiple?: boolean | undefined
  searchable?: boolean | undefined
  loadOptions?: ((q: string) => Promise<Opt<T>[]>) | undefined
  placeholder?: string | undefined
  searchPlaceholder?: string | undefined
  summary?: ((selected: Opt<T>[]) => ReactNode) | undefined
  trigger?: ((p: { ref: RefObject<HTMLButtonElement>; onClick: (event?: ReactMouseEvent) => void; open: boolean; count: number }) => ReactNode) | undefined
  matchWidth?: boolean | undefined
  width?: number | undefined
  size?: 'sm' | undefined
  ariaLabel?: string | undefined
  emptyLabel?: string | undefined
  footer?: ReactNode | undefined
  clearLabel?: string | undefined
}) {
  const t = useLabT(); const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [remote, setRemote] = useState<Opt<T>[] | null>(null)
  const [busy, setBusy] = useState(false)
  const known = useRef(new Map<string, Opt<T>>())
  options.forEach(o => known.current.set(o.id, o))
  remote?.forEach(o => known.current.set(o.id, o))
  useEffect(() => {
    if (!loadOptions || !open) return
    const load = loadOptions; let stale = false; setBusy(true)
    const h = window.setTimeout(() => { load(q).then((r) => { if (!stale) { setRemote(r); setBusy(false) } }, () => { if (!stale) { setRemote([]); setBusy(false) } }) }, q ? 220 : 0)
    return () => { stale = true; clearTimeout(h) }
  }, [q, open, loadOptions])
  const needle = q.trim().toLowerCase()
  const list = loadOptions ? (remote ?? []) : needle ? options.filter(o => `${o.label} ${o.sub ?? ''} ${o.group ?? ''}`.toLowerCase().includes(needle)) : options
  const selected = value.map(v => known.current.get(v)).filter(Boolean) as Opt<T>[]
  const close = () => { setOpen(false); setQ('') }
  const toggle = (o: Opt<T>) => { if (o.disabled) return; if (multiple) onChange(value.includes(o.id) ? value.filter(x => x !== o.id) : [...value, o.id]); else { onChange([o.id]); close(); ref.current?.focus() } }
  let last: string | undefined
  const node = trigger ? trigger({ ref: ref, onClick: (event) =>{ event?.stopPropagation(); disabled ? undefined : open ? close() : setOpen(true) }, open, count: value.length }) : (
    <button ref={ref} type="button" className={cx(css.input, css.selectTrigger)} data-size={size} data-s={open ? 'focus' : undefined} aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel} onClick={(event) =>{ event.stopPropagation(); open ? close() : setOpen(true) }}>
      <span className={cx(css.grow, css.trunc, css.tUiReg)} style={{ textAlign: 'left', color: selected.length ? 'var(--dsw-text-1)' : 'var(--dsw-text-3)' }}>{selected.length ? (summary ? summary(selected) : multiple && selected.length > 1 ? t('selected', { length: selected.length }) : selected[0]!.label) : placeholder}</span><I icon={ChevronDown} size={14} />
    </button>
  )
  return <>
    {node}
    <Popover anchor={ref} open={open} onClose={close} role="listbox" matchWidth={matchWidth && !trigger} width={width ?? 260}>
      {(searchable || loadOptions) && <div data-sel-search="" className={css.selSearch}><Search size={14} /><input autoFocus value={q} onChange={(e) => { setQ(e.target.value); onQuery?.(e.target.value) }} placeholder={searchPlaceholder ?? t('search')} aria-label={searchPlaceholder ?? t('search')} />{busy && <Loader2 size={14} className={css.spin} />}</div>}
      <div className={css.selList} aria-multiselectable={multiple || undefined}>
        {!busy && list.length === 0 && <div className={cx(css.selEmpty, css.tUiReg, css.c3)}>{emptyLabel ?? (loadOptions && !q ? t('typeToSearch') : t('noMatches'))}</div>}
        {list.map((o) => {
          const on = value.includes(o.id)
          const head = o.group && o.group !== last ? <div key={`g-${o.group}`} className={cx(css.selGroup, css.tLabel)} role="presentation">{o.group}</div> : null
          last = o.group
          const sub = o.disabled && o.disabledReason ? o.disabledReason : o.sub
          return <div key={o.id} style={{ display: 'contents' }}>{head}
            <button type="button" role="option" aria-selected={on} aria-disabled={o.disabled || undefined} data-s={o.disabled ? 'disabled' : undefined} tabIndex={-1} title={o.disabledReason} className={cx(css.menuItem, css.selOpt)} data-two={sub ? true : undefined} onClick={(e) => { e.stopPropagation(); toggle(o) }}>
              {multiple && <span className={css.check} data-on={on}>{on && <Check size={12} strokeWidth={2.5} />}</span>}
              {o.art ?? (o.icon && <I icon={o.icon} size={14} />)}
              <span className={cx(css.grow, css.col)} style={{ minWidth: 0 }}><span className={cx(css.trunc, o.mono === true && css.mono)}>{o.label}</span>{sub && <span className={cx(css.tCaption, css.c3, css.trunc)}>{sub}</span>}</span>
              {o.hint && <span className={cx(css.c3, css.tCaption)}>{o.hint}</span>}
              {!multiple && on && <Check size={14} />}
            </button></div>
        })}
      </div>
      {createSlot && q.trim() && <div className={css.selCreate}>{createSlot(q.trim(), close)}</div>}
      {(footer || (multiple && value.length > 0)) && <div className={css.selFoot}>{multiple && value.length > 0 && <button type="button" className={cx(css.selClear, css.tCaption, css.c2)} onClick={(e) => { e.stopPropagation(); onChange([]) }}>{clearLabel ?? t('clear')} ({value.length})</button>}<span className={css.grow} />{footer}</div>}
    </Popover>
  </>
}
