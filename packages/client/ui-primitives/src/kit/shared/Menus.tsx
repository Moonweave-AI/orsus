/* oxlint-disable @stylistic/max-len, @stylistic/member-delimiter-style, eslint/no-unused-expressions, typescript/no-non-null-assertion -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import { Button } from '../../Button.tsx'
import type { LabIcon } from '../types.ts'
import { I } from '../Icon.tsx'
import { cx } from '../cx.ts'
import { useLabT } from './copy.ts'
import css from '../kit.module.css'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import {
  Archive, ArrowUpRight, Bell, Bookmark, Check, ChevronDown, ChevronLeft, ChevronRight, Columns2, Copy, Download,
  FilePlus2, Files, FolderInput, FolderSearch, History, Link2, Loader2, MessageSquare, Moon, PanelRightClose,
  Pencil, Pin, Plus, Power, RotateCcw, RefreshCw, Save, Search, Share2, SlidersHorizontal, Star, Trash2, Upload,
  X, CircleX,
} from 'lucide-react'
import { Popover } from './Popover.tsx'
import { keyHint } from '../../ShortcutKeys.tsx'
import type { Opt } from './SelectMenu.tsx'

/* ---------- Menu and ContextMenu ---------- */
export type MenuEntry =
  | { type?: 'item' | undefined; id: string; label: string; icon?: LabIcon | undefined; shortcut?: string | undefined; danger?: boolean | undefined; disabled?: boolean | undefined; checked?: boolean | undefined; role?: 'menuitemradio' | 'menuitemcheckbox' | undefined; onSelect?: (() => void) | undefined }
  | { type: 'submenu'; id: string; label: string; icon?: LabIcon | undefined; items: MenuEntry[]; disabled?: boolean | undefined }
  | { type: 'label'; label: string } | { type: 'sep' }

/** Common action ids have the same mark in toolbar menus and right-click menus. */
const ACTION_ICONS: Readonly<Partial<Record<string, LabIcon>>> = {
  wake: Power, sleep: Moon, restart: RefreshCw, reset: RotateCcw, remove: Trash2, notif: Bell, custom: SlidersHorizontal,
  close: X, others: CircleX, right: PanelRightClose, saved: Bookmark, split: Columns2, reveal: FolderSearch,
  update: RefreshCw, save: Save, manage: SlidersHorizontal, dupe: Copy,
  add: Plus, new: Plus, create: Plus, edit: Pencil, rename: Pencil, copy: Copy, dup: Copy, duplicate: Copy,
  move: FolderInput, archive: Archive, delete: Trash2, del: Trash2, trash: Trash2, restore: RotateCcw,
  link: Link2, 'copy-link': Link2, share: Share2, open: ArrowUpRight, comment: MessageSquare, pin: Pin,
  fav: Star, history: History, hist: History, templates: FilePlus2, savetpl: Files, tplm: SlidersHorizontal,
  impexp: Upload, import: Upload, export: Download, settings: SlidersHorizontal,
}

/**
 * The rows of one menu level. A submenu replaces them in place, under a row that returns to its parent. `onLeave` moves
 * the focus back to the control that opened the menu before the chosen action runs: an action that opens a dialog or a
 * field then moves it on, and the dialog returns it to that control.
 */
function MenuList({ items, extra, onLeave, onDone }: { items: MenuEntry[]; extra?: ((close: () => void) => ReactNode) | undefined; onLeave: () => void; onDone: () => void }) {
  const t = useLabT()
  const [path, setPath] = useState<readonly string[]>([])
  const list = useRef<HTMLDivElement>(null)
  const returnTo = useRef<string | undefined>(undefined)
  let current = items
  let heading: string | undefined
  for (const id of path) {
    const next = current.find(item => item.type === 'submenu' && item.id === id)
    if (next?.type !== 'submenu') break
    current = next.items
    heading = next.label
  }
  const back = () => { returnTo.current = path.at(-1); setPath(path.slice(0, -1)) }
  useLayoutEffect(() => {
    const root = list.current
    if (root === null || (path.length === 0 && returnTo.current === undefined)) return
    const options = [...root.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled):not([data-menu-back]),[role="menuitemradio"]:not(:disabled):not([data-menu-back]),[role="menuitemcheckbox"]:not(:disabled):not([data-menu-back])')]
    const last = returnTo.current
    returnTo.current = undefined
    const target = last === undefined ? options.find(row => row.hasAttribute('data-current')) : options.find(row => row.dataset['branch'] === last)
    if (root.parentElement !== null) root.parentElement.scrollTop = 0
    ;(target ?? options[0] ?? root.querySelector<HTMLElement>('[data-menu-back]'))?.focus()
  }, [path])
  return (
    <div ref={list} onKeyDown={(e) => { if (heading !== undefined && e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); back() } }}>
      {heading !== undefined && (
        <button type="button" role="menuitem" tabIndex={-1} data-menu-back="" className={css.menuItem} aria-label={t('menuBack')} onClick={(e) => { e.stopPropagation(); back() }}>
          <ChevronLeft size={16} /><span className={css.trunc}>{heading}</span>
        </button>
      )}
      {heading === undefined && extra !== undefined && <div data-menu-extra="">{extra(onDone)}</div>}
      {current.map((m, i) => {
        if (m.type === 'sep') return <div key={`s${i}`} className={css.menuSep} role="separator" />
        if (m.type === 'label') return <div key={`l${i}`} className={css.menuLabel} role="presentation">{m.label}</div>
        const icon = m.icon ?? (m.type !== 'submenu' && m.checked !== undefined ? undefined : ACTION_ICONS[m.id])
        if (m.type === 'submenu') {
          const enter = () => { setPath([...path, m.id]) }
          return (
            <button key={m.id} type="button" role="menuitem" tabIndex={-1} aria-haspopup="menu" data-branch={m.id} disabled={m.disabled} data-s={m.disabled ? 'disabled' : undefined} className={css.menuItem}
              onClick={(e) => { e.stopPropagation(); enter() }}
              onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); enter() } }}>
              <span className={css.menuLead} aria-hidden="true">{icon && <I icon={icon} size={14} />}</span><span className={cx(css.grow, css.trunc)}>{m.label}</span><ChevronRight size={14} />
            </button>
          )
        }
        const itemRole = m.checked === undefined ? 'menuitem' : (m.role ?? 'menuitemcheckbox')
        return (
          <button key={m.id} type="button" role={itemRole} aria-checked={m.checked === undefined ? undefined : m.checked} tabIndex={-1} className={css.menuItem} data-current={m.checked || undefined} data-danger={m.danger || undefined} data-s={m.disabled ? 'disabled' : undefined} disabled={m.disabled}
            onClick={(e) => { e.stopPropagation(); onLeave(); m.onSelect?.(); onDone() }}>
            <span className={css.menuLead} aria-hidden="true">{icon ? <I icon={icon} size={14} /> : m.checked === true ? <Check size={14} /> : null}</span>
            <span className={cx(css.grow, css.trunc)}>{m.label}</span>{icon && m.checked && <Check size={14} />}
            {m.shortcut && <span className={css.sc}><kbd className={css.kbd}>{keyHint(m.shortcut)}</kbd></span>}
          </button>
        )
      })}
    </div>
  )
}

/**
 * Menu with sections (`label`, `sep`), shortcuts, destructive items, checked items and in-place submenus (click or ArrowRight opens, ArrowLeft or Escape returns one level). `trigger` can render any element: spread `ref`, `onClick` and `aria-*` onto it. `extra` draws contributed `menuitem` rows above the items and receives the function that closes the menu.
 */
export function Menu({ trigger, items, extra, align, width = 220, label, numberKeys, onOpenChange }: { trigger: (p: { ref: RefObject<HTMLButtonElement>; onClick: (event?: ReactMouseEvent) => void; open: boolean; 'aria-haspopup': 'menu'; 'aria-expanded': boolean }) => ReactNode; items: MenuEntry[]; extra?: ((close: () => void) => ReactNode) | undefined; align?: 'start' | 'end' | undefined; width?: number | undefined; label?: string | undefined; numberKeys?: boolean | undefined; onOpenChange?: ((open: boolean) => void) | undefined }) {
  const ref = useRef<HTMLButtonElement>(null); const [open, setOpen] = useState(false)
  // The owner is told after the render: a state updater must not set another component's state.
  const told = useRef(false)
  useEffect(() => {
    if (told.current === open) return
    told.current = open
    onOpenChange?.(open)
  }, [open, onOpenChange])
  return <>
    {trigger({ ref: ref, onClick: (event) =>{ event?.stopPropagation(); setOpen(o => !o) }, open, 'aria-haspopup': 'menu', 'aria-expanded': open })}
    <Popover anchor={ref} open={open} onClose={() =>{  setOpen(false) }} align={align} width={width} label={label} numberKeys={numberKeys}><MenuList items={items} extra={extra} onLeave={() => { ref.current?.focus({ preventScroll: true }) }} onDone={() =>{  setOpen(false) }} /></Popover>
  </>
}

/** Right-click (and Shift+F10 / the context-menu key) menu for the wrapped area. Items are built lazily so they can depend on the target. */
export function ContextMenu({ items, children, width = 220 }: { items: MenuEntry[] | ((target: HTMLElement) => MenuEntry[]); children: ReactNode; width?: number | undefined }) {
  const [at, setAt] = useState<{ x: number; y: number; list: MenuEntry[] } | null>(null)
  const anchor = useRef<HTMLSpanElement>(null)
  const origin = useRef<HTMLElement | null>(null)
  const resolve = (el: HTMLElement) => (typeof items === 'function' ? items(el) : items)
  const show = (el: HTMLElement, x: number, y: number): boolean => {
    const list = resolve(el)
    if (list.length === 0) return false
    origin.current = el.closest<HTMLElement>('button, a[href], input, textarea, [tabindex]')
    setAt({ x, y, list })
    return true
  }
  // Focus returns to the row unless the chosen item moved it, for example into a dialog or a name field.
  useEffect(() => {
    const from = origin.current
    if (at !== null || from === null) return
    origin.current = null
    if (from.ownerDocument.activeElement === from.ownerDocument.body) from.focus({ preventScroll: true })
  }, [at])
  return (
    <div style={{ display: 'contents' }}
      onContextMenu={(e) => { if (show(e.target as HTMLElement, e.clientX, e.clientY)) e.preventDefault() }}
      onKeyDown={(e) => { if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return; const r = (e.target as HTMLElement).getBoundingClientRect(); if (show(e.target as HTMLElement, r.left + 8, r.bottom)) e.preventDefault() }}>
      {children}
      {at && <span ref={anchor} style={{ position: 'fixed', left: at.x, top: at.y, width: 0, height: 0 }} />}
      <Popover anchor={anchor} open={!!at} onClose={() =>{  setAt(null) }} width={width}>{at && <MenuList items={at.list} onLeave={() => { origin.current?.focus({ preventScroll: true }) }} onDone={() =>{  setAt(null) }} />}</Popover>
    </div>
  )
}

/* ---------- Picker (single or multi select, search, async, custom trigger) ---------- */
/**
 * Option picker for filters and fields. `multiple` shows checkbox rows and stays open; single mode closes on pick. `searchable` filters `options` locally; `loadOptions(query)` replaces local filtering with debounced async search-as-you-type (loading and empty states, stale responses dropped).
 * Options use `Opt` (sub-line, leading art, groups, mono, disabled with reason). `trigger` renders any element; otherwise a select-style button with a summary (`summary(selected)` or "N selected") is used. `width`/`matchWidth` size the popover.
 */
export function Picker<T extends string>({ value, onChange, options, multiple, searchable, loadOptions, placeholder, searchPlaceholder, summary, trigger, matchWidth = true, width, size, ariaLabel, emptyLabel, footer, clearLabel, disabled, quiet, createSlot, onQuery }: { /** Shows the default button as plain text with a chevron, for a value at the end of a setting row. */ quiet?: boolean | undefined; /** Disables opening (read-only property). */ disabled?: boolean | undefined; /** Renders a create row below the list for the typed query, for example a "Create 'x'" button; call `close` after creating. Shown only when the query is non-empty. */ createSlot?: ((q: string, close: () => void) => ReactNode) | undefined; /** Called whenever the typed query changes. */ onQuery?: ((q: string) => void) | undefined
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
    <button ref={ref} type="button" className={cx(css.input, css.selectTrigger)} data-size={size} data-quiet={quiet || undefined} data-s={open ? 'focus' : undefined} aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel} onClick={(event) =>{ event.stopPropagation(); open ? close() : setOpen(true) }}>
      <span className={cx(css.grow, css.trunc, css.tUiReg)} style={{ textAlign: 'left', color: selected.length ? 'var(--dsw-text-1)' : 'var(--dsw-text-3)' }}>{selected.length ? (summary ? summary(selected) : multiple && selected.length > 1 ? t('selected', { length: selected.length }) : selected[0]!.label) : placeholder}</span><I icon={ChevronDown} size={14} />
    </button>
  )
  return <>
    {node}
    <Popover anchor={ref} open={open} onClose={close} role="listbox" matchWidth={matchWidth && !trigger && !quiet} width={width ?? 260}>
      {(searchable || loadOptions) && <div data-sel-search="" className={css.selSearch}><Search size={14} /><input autoFocus value={q} onChange={(e) => { setQ(e.target.value); onQuery?.(e.target.value) }} placeholder={searchPlaceholder ?? t('search')} aria-label={searchPlaceholder ?? t('search')} />{busy && <Loader2 size={14} className={css.spin} />}</div>}
      <div className={css.selList} aria-multiselectable={multiple || undefined}>
        {!busy && list.length === 0 && <div className={cx(css.selEmpty, css.tUiReg, css.c3)}>{emptyLabel ?? (loadOptions && !q ? t('typeToSearch') : t('noMatches'))}</div>}
        {(() => {
          const hasLead = list.some(o => o.art !== undefined || o.icon !== undefined)
          return list.map((o) => {
            const on = value.includes(o.id)
            const head = o.group && o.group !== last ? <div key={`g-${o.group}`} className={cx(css.selGroup, css.tLabel)} role="presentation">{o.group}</div> : null
            last = o.group
            const sub = o.disabled && o.disabledReason ? o.disabledReason : o.sub
            const lead = o.art ?? (o.icon ? <I icon={o.icon} size={14} /> : undefined)
            return <div key={o.id} style={{ display: 'contents' }}>{head}
              <button type="button" role="option" aria-selected={on} aria-disabled={o.disabled || undefined} data-s={o.disabled ? 'disabled' : undefined} tabIndex={-1} title={o.disabledReason} className={cx(css.menuItem, css.selOpt)} data-two={sub ? true : undefined} onClick={(e) => { e.stopPropagation(); toggle(o) }}>
                {multiple && <span className={css.check} data-on={on}>{on && <Check size={12} strokeWidth={2.5} />}</span>}
                {hasLead && (o.art !== undefined ? lead : <span className={css.menuLead} aria-hidden="true">{lead}</span>)}
                <span className={cx(css.grow, css.col)} style={{ minWidth: 0 }}><span className={cx(css.trunc, o.mono === true && css.mono)}>{o.label}</span>{sub && <span className={cx(css.tCaption, css.c3, css.trunc)}>{sub}</span>}</span>
                {o.hint && <span className={cx(css.c3, css.tCaption)}>{o.hint}</span>}
                {!multiple && on && <Check size={14} />}
              </button></div>
          })
        })()}
      </div>
      {createSlot && q.trim() && <div className={css.selCreate}>{createSlot(q.trim(), close)}</div>}
      {(footer || (multiple && value.length > 0)) && <div className={css.selFoot}>{multiple && value.length > 0 && <Button size="xs" className={css.selClear} onClick={(e) => { e.stopPropagation(); onChange([]) }}>{clearLabel ?? t('clear')} ({value.length})</Button>}<span className={css.grow} />{footer}</div>}
    </Popover>
  </>
}
