/* oxlint-disable @stylistic/max-len, @stylistic/member-delimiter-style, eslint/no-unused-expressions -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import type { LabIcon } from '../types.ts'
import { I } from '../Icon.tsx'
import { cx } from '../cx.ts'
import { useLabT } from './copy.ts'
import css from '../kit.module.css'
import { Fragment, useRef, useState, type ReactNode } from 'react'
import { Ban, Check, ChevronDown, Eye, Search, HelpCircle, Pencil, Undo2, Plus, ShieldCheck, ShieldQuestion, ShieldX } from 'lucide-react'
import { Popover } from './Popover.tsx'
export interface Opt<T extends string> {
  id: T; label: string; icon?: LabIcon | undefined
  /** Right-aligned short hint on the option line. */
  hint?: string | undefined
  /** Second line under the label (model description, price, context window). */
  sub?: string | undefined
  /** Leading art replacing `icon`: logo, monogram or avatar node (16 to 20px). */
  art?: ReactNode | undefined
  /** Typed person kind (`'human'` or `'agent'`) for person options without relying on localized `sub` copy. */
  personKind?: 'human' | 'agent' | undefined
  /** Optional persisted agent avatar specification (`"<shape>:<color>"`) for person options. */
  avatar?: string | undefined
  /** Group heading the option is listed under; options with the same group must be adjacent. */
  group?: string | undefined
  /** Render the label in the monospace face (model ids, paths, commands). */
  mono?: boolean | undefined
  disabled?: boolean | undefined
  /** Why the option is disabled; shown as its sub-line in warning-free text-3 and in the tooltip. */
  disabledReason?: string | undefined
}
const TRIGGER_WIDTHS: Readonly<Record<'sm' | 'md' | 'lg', number>> = { sm: 96, md: 168, lg: 280 }

/**
 * Single-choice select with a portal listbox, keyboard operable (Enter or ArrowDown opens, arrows move, Enter picks, Esc closes).
 * `searchable` adds a filter field that takes focus on open (ArrowDown moves into the list); groups, sub-lines, leading art and disabled-with-reason options are described on `Opt`.
 */
export function SelectMenu<T extends string>({ value, options, onChange, placeholder, size, ariaLabel, matchWidth = true, width, triggerWidth, error, searchable, searchPlaceholder, emptyLabel, numberKeys, creatable, quiet, disabled }: { /** The trigger cannot be opened; it keeps showing the value. */ disabled?: boolean | undefined; /** Ghost trigger for settings rows: value plus chevron, no fill until hover. */ quiet?: boolean | undefined; /** Adds a "Create 'x'" row (needs `searchable`) when the typed text matches no option exactly; `onCreate` receives the typed name and the menu closes. `label` builds the row text. */ creatable?: { label?: (q: string) => string; onCreate: (q: string) => void } | undefined; numberKeys?: boolean | undefined; value?: T | undefined; options: Opt<T>[]; onChange: (v: T) => void; placeholder?: string | undefined; size?: 'sm' | undefined; ariaLabel?: string | undefined; matchWidth?: boolean | undefined; width?: number | undefined; /** Optional fixed or preset width for the trigger button in inline toolbars. */ triggerWidth?: 'sm' | 'md' | 'lg' | 'full' | number | undefined; error?: boolean | undefined; searchable?: boolean | undefined; searchPlaceholder?: string | undefined; emptyLabel?: string | undefined }) {
  const t = useLabT()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const cur = options.find(o => o.id === value)
  const close = () => { setOpen(false); setQ('') }
  const needle = q.trim().toLowerCase()
  const shown = needle ? options.filter(o => `${o.label} ${o.sub ?? ''} ${o.group ?? ''}`.toLowerCase().includes(needle)) : options
  const hasSub = options.some(o => o.sub || o.disabledReason)
  const triggerStyle = triggerWidth === undefined
    ? undefined
    : triggerWidth === 'full'
      ? { width: '100%' }
      : { width: typeof triggerWidth === 'number' ? triggerWidth : TRIGGER_WIDTHS[triggerWidth], maxWidth: '100%', flex: 'none' }
  let lastGroup: string | undefined
  return <>
    <button ref={ref} type="button" disabled={disabled} className={cx(css.input, css.selectTrigger)} style={triggerStyle} data-quiet={quiet || undefined} data-size={size} data-s={open ? 'focus' : error ? 'error' : undefined} aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel}
      onClick={() =>{ open ? close() : setOpen(true) }} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) } }}>
      {cur?.art ?? (cur?.icon && <I icon={cur.icon} size={14} />)}
      <span className={cx(css.grow, css.trunc, css.tUiReg, cur?.mono === true && css.mono)} style={{ textAlign: 'left', color: cur ? 'var(--dsw-text-1)' : 'var(--dsw-text-3)' }}>{cur?.label ?? placeholder}</span><I icon={ChevronDown} size={14} />
    </button>
    <Popover anchor={ref} open={open} onClose={close} role="listbox" matchWidth={matchWidth && !quiet} width={width ?? 220} numberKeys={numberKeys && !searchable}>
      {searchable && <div data-sel-search="" className={css.selSearch}><Search size={14} /><input autoFocus value={q} onChange={(e) =>{  setQ(e.target.value) }} placeholder={searchPlaceholder ?? t('search')} aria-label={searchPlaceholder ?? t('search')} /></div>}
      <div className={css.selList}>
        {shown.length === 0 && !(creatable && needle) && <div className={cx(css.selEmpty, css.tUiReg, css.c3)}>{emptyLabel ?? t('noMatches')}</div>}
        {(() => {
          const hasLead = shown.some(o => o.art !== undefined || o.icon !== undefined)
          return shown.map((o) => {
            const head = o.group !== lastGroup && o.group ? <div key={`g-${o.group}`} className={cx(css.selGroup, css.tLabel)} role="presentation">{o.group}</div> : null
            lastGroup = o.group
            const sub = o.disabled && o.disabledReason ? o.disabledReason : o.sub
            const lead = o.art ?? (o.icon ? <I icon={o.icon} size={14} /> : undefined)
            return <Fragment key={o.id}>{head}
              <button type="button" role="option" aria-selected={o.id === value} aria-disabled={o.disabled || undefined} data-s={o.disabled ? 'disabled' : undefined} tabIndex={-1} title={o.disabledReason} className={cx(css.menuItem, css.selOpt)} data-two={hasSub && sub ? true : undefined}
                onClick={() => { if (o.disabled) return; onChange(o.id); close(); ref.current?.focus() }}>
                {hasLead && (o.art !== undefined ? lead : <span className={css.menuLead} aria-hidden="true">{lead}</span>)}
                <span className={cx(css.grow, css.col)} style={{ minWidth: 0 }}><span className={cx(css.trunc, o.mono === true && css.mono)}>{o.label}</span>{sub && <span className={cx(css.tCaption, css.c3, css.trunc)}>{sub}</span>}</span>
                {o.hint && <span className={cx(css.c3, css.tCaption)}>{o.hint}</span>}
                {o.id === value && <Check size={14} />}
              </button>
            </Fragment>
          })
        })()}
        {creatable && needle && !options.some(o => o.label.trim().toLowerCase() === needle) && (
          <button type="button" role="option" aria-selected={false} tabIndex={-1} className={cx(css.menuItem, css.selOpt)} onClick={() => { creatable.onCreate(q.trim()); close(); ref.current?.focus() }}>
            <Plus size={14} /><span className={cx(css.grow, css.trunc)}>{creatable.label ? creatable.label(q.trim()) : t('create', { p1: q.trim() })}</span>
          </button>
        )}
      </div>
    </Popover>
  </>
}

export type Permission = 'read' | 'ask' | 'write'
export type PermissionOrOff = Permission | 'off'
export type PolicyDecision = 'allow' | 'ask' | 'deny'
type PermBase = { ariaLabel?: string | undefined; /** Names what "Default (inherit)" inherits, for example "Workspace policy: Ask". */ inheritLabel?: string | undefined }
type Core<V> = PermBase & { value: V; onChange: (v: V) => void }
type PermProps =
  | (Core<Permission> & { allowOff?: false | undefined; inherit?: false | undefined; policy?: false | undefined })
  | (Core<Permission | 'inherit'> & { allowOff?: false | undefined; inherit: true; policy?: false | undefined })
  | (Core<PermissionOrOff> & { allowOff: true; inherit?: false | undefined; policy?: false | undefined })
  | (Core<PermissionOrOff | 'inherit'> & { allowOff: true; inherit: true; policy?: false | undefined })
  | (Core<PolicyDecision> & { policy: true; inherit?: false | undefined; allowOff?: false | undefined })
  | (Core<PolicyDecision | 'inherit'> & { policy: true; inherit: true; allowOff?: false | undefined })
/**
 * Read / Ask / Write permission control for plugin tools (owner decision). `allowOff` prepends "Off" for a capability that is not granted to this agent; `inherit` prepends "Default (inherit)".
 * `policy` switches to the authority-policy vocabulary Allow / Ask / Deny, used for capability rows such as run.start or agent.create; it is separate from the plugin Read/Ask/Write matrix, which is the plugin-tool slice of the same policy.
 */
export function PermissionSelect(props: PermProps) {
  const t = useLabT(); const { value, ariaLabel, inherit } = props
  const base: Opt<string>[] = props.policy ? [
    { id: 'allow', label: t('allow'), icon: ShieldCheck, hint: t('runsAndIsLogged') },
    { id: 'ask', label: t('ask'), icon: ShieldQuestion, hint: t('asksAnApproverFirst') },
    { id: 'deny', label: t('deny'), icon: ShieldX, hint: t('notAllowed') },
  ] : [
    ...(props.allowOff ? [{ id: 'off', label: t('off'), icon: Ban, hint: t('notGranted') }] : []),
    { id: 'read', label: t('read'), icon: Eye, hint: t('lookOnly') },
    { id: 'ask', label: t('ask'), icon: HelpCircle, hint: t('asksBeforeChanges') },
    { id: 'write', label: t('write'), icon: Pencil, hint: t('changesOnItsOwn') },
  ]
  const opts: Opt<string>[] = inherit ? [{ id: 'inherit', label: t('defaultInherit'), icon: Undo2, hint: props.inheritLabel }, ...base] : base
  return <div style={{ width: 132 }} data-off={value === 'off' || undefined}><SelectMenu size="sm" value={value} options={opts} onChange={(v) =>{  (props.onChange as (v: string) => void)(v) }} ariaLabel={ariaLabel} matchWidth={false} width={240} /></div>
}
