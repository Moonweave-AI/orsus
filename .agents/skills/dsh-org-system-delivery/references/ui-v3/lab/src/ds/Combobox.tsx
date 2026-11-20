/** Combobox (single or multiple, searchable) and MemberPicker (avatar rows). Listbox pattern with aria-activedescendant. */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from './cx.ts'
import { Avatar, type AvatarPerson } from './Avatar.tsx'
import { IconCheck, IconChevronsUpDown, IconClose, IconSearch } from './icons.tsx'
import { useDsLabels } from './labels.tsx'
import css from './Combobox.module.css'

/** One option; `leading` renders before the label (an Avatar, icon). */
export interface ComboboxOption { value: string; label: string; description?: string | undefined; leading?: ReactNode; disabled?: boolean }

interface ComboboxBase {
  options: readonly ComboboxOption[]
  placeholder?: string
  searchPlaceholder?: string
  emptyLabel?: string
  disabled?: boolean
  invalid?: boolean
  className?: string
  'aria-label'?: string
  id?: string
}

/** Single (`string`) or multiple (`string[]`) selection. */
export type ComboboxProps = ComboboxBase & (
  | { multiple?: false; value: string; onChange: (value: string) => void }
  | { multiple: true; value: readonly string[]; onChange: (value: string[]) => void }
)

/**
 * Searchable select. Arrow keys move the active option, Enter selects, Escape closes, typing filters.
 * @param props.multiple - allow several values; selected ones render as removable chips and the list stays open.
 */
export function Combobox(props: ComboboxProps) {
  const { options, placeholder, searchPlaceholder, emptyLabel, disabled = false, invalid = false, className } = props
  const labels = useDsLabels()
  const uid = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const selected = props.multiple === true ? props.value : props.value === '' ? [] : [props.value]
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q === '' ? options : options.filter(o => `${o.label} ${o.description ?? ''}`.toLowerCase().includes(q))
  }, [options, query])

  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const onDown = (e: PointerEvent) => { if (root.current?.contains(e.target as Node) !== true) close(false) }
    document.addEventListener('pointerdown', onDown)
    return () => { document.removeEventListener('pointerdown', onDown) }
  }, [open])
  useEffect(() => { setActive(0) }, [query, open])
  useEffect(() => {
    if (open) document.getElementById(`${uid}-opt-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open, uid])

  function close(refocus: boolean) {
    setOpen(false)
    setQuery('')
    if (refocus) trigger.current?.focus()
  }
  function choose(option: ComboboxOption) {
    if (option.disabled === true) return
    if (props.multiple === true) {
      const has = props.value.includes(option.value)
      props.onChange(has ? props.value.filter(v => v !== option.value) : [...props.value, option.value])
    } else {
      props.onChange(option.value)
      close(true)
    }
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(i => Math.min(i + 1, filtered.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(i => Math.max(i - 1, 0)) }
    else if (e.key === 'Home') { e.preventDefault(); setActive(0) }
    else if (e.key === 'End') { e.preventDefault(); setActive(filtered.length - 1) }
    else if (e.key === 'Enter') { e.preventDefault(); const o = filtered[active]; if (o !== undefined) choose(o) }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true) }
    else if (e.key === 'Tab') close(false)
  }
  const chosen = selected.map(v => options.find(o => o.value === v)).filter((o): o is ComboboxOption => o !== undefined)

  return (
    <div className={cx(css.root, className)} ref={root}>
      <button ref={trigger} type="button" id={props.id} className={cx(css.trigger, invalid && css.invalid, open && css.open)} disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={`${uid}-list`} aria-label={props['aria-label']} aria-invalid={invalid || undefined}
        onClick={() => { setOpen(o => !o) }}
        onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) } }}>
        <span className={css.value}>
          {chosen.length === 0
            ? <span className={css.placeholder}>{placeholder}</span>
            : props.multiple === true
              ? chosen.map(o => (
                <span className={css.chip} key={o.value}>
                  {o.leading}<span className={css.chipLabel}>{o.label}</span>
                  <span role="button" tabIndex={-1} className={css.chipX} aria-label={`${labels.remove} ${o.label}`}
                    onClick={e => { e.stopPropagation(); choose(o) }}><IconClose size={12} /></span>
                </span>))
              : <span className={css.single}>{chosen[0]?.leading}<span>{chosen[0]?.label}</span></span>}
        </span>
        <IconChevronsUpDown size={14} className={css.chevron} />
      </button>
      {open && (
        <div className={css.panel}>
          <div className={css.searchRow}>
            <IconSearch size={14} />
            <input ref={search} className={css.search} role="combobox" aria-expanded="true" aria-controls={`${uid}-list`} aria-autocomplete="list"
              aria-activedescendant={filtered.length > 0 ? `${uid}-opt-${active}` : undefined} aria-label={searchPlaceholder ?? labels.search}
              placeholder={searchPlaceholder ?? labels.search} value={query} onChange={e => { setQuery(e.target.value) }} onKeyDown={onKey} />
          </div>
          <ul className={css.list} id={`${uid}-list`} role="listbox" aria-multiselectable={props.multiple === true || undefined}>
            {filtered.length === 0 && <li className={css.empty} role="presentation">{emptyLabel ?? labels.noResults}</li>}
            {filtered.map((o, i) => {
              const on = selected.includes(o.value)
              return (
                <li key={o.value} id={`${uid}-opt-${i}`} role="option" aria-selected={on} aria-disabled={o.disabled || undefined}
                  className={cx(css.option, i === active && css.active, o.disabled && css.optDisabled)}
                  onPointerMove={() => { setActive(i) }} onClick={() => { choose(o) }}>
                  {o.leading}
                  <span className={css.optText}><span className={css.optLabel}>{o.label}</span>{o.description !== undefined && <span className={css.optDesc}>{o.description}</span>}</span>
                  {on && <IconCheck size={14} className={css.check} />}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

/** A person (human or agent) that can be picked. */
export interface MemberOption extends AvatarPerson { id: string; role?: string }

/**
 * Combobox preset for people: avatar rows with the role as description.
 * @param props.people - candidates; `value` holds ids.
 */
export function MemberPicker(props: Omit<ComboboxBase, 'options'> & { people: readonly MemberOption[] } & (
  | { multiple?: false; value: string; onChange: (value: string) => void }
  | { multiple: true; value: readonly string[]; onChange: (value: string[]) => void })) {
  const { people, ...rest } = props
  const options = people.map(p => ({ value: p.id, label: p.name, description: p.role, leading: <Avatar kind={p.kind} name={p.name} src={p.src} size={20} /> }))
  return <Combobox {...(rest as ComboboxProps)} options={options} />
}
