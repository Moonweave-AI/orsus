/* oxlint-disable @stylistic/max-len, typescript/no-unnecessary-condition -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import type { LabIcon } from '../types.ts'
import { IconButton } from '../Button.tsx'
import { I } from '../Icon.tsx'
import { cx } from '../cx.ts'
import { useLabT, type LabT } from './copy.ts'
import css from '../lab.module.css'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'

/** Label, control slot, then error (danger) or hint line. All shared fields use it so spacing and messages match. */
function FieldShell({ id, label, hint, error, children, optional }: { id: string; label?: ReactNode | undefined; hint?: ReactNode | undefined; error?: string | undefined; children: ReactNode; optional?: boolean | undefined }) {
  const t = useLabT()
  return <div className={css.field}>{label && <label htmlFor={id}>{label}{optional && <span className={css.c3}> · {t('optional')}</span>}</label>}{children}{error ? <span className={css.hint} data-e="true" id={`${id}-m`}>{error}</span> : hint && <span className={css.hint} id={`${id}-m`}>{hint}</span>}</div>
}

/** Single-line or multiline text field with label, hint, error, leading icon, trailing suffix node, mono face and character counter. Controlled. */
export function TextField({ label, value, onChange, placeholder, hint, error, icon, suffix, mono, type = 'text', disabled, multiline, rows = 3, maxLength, size, optional, autoFocus, id: idProp, onBlur }: { label?: ReactNode | undefined; value: string; onChange: (v: string) => void; placeholder?: string | undefined; hint?: ReactNode | undefined; error?: string | undefined; icon?: LabIcon | undefined; suffix?: ReactNode | undefined; mono?: boolean | undefined; type?: 'text' | 'password' | 'email' | 'url' | 'search' | undefined; disabled?: boolean | undefined; multiline?: boolean | undefined; rows?: number | undefined; maxLength?: number | undefined; size?: 'sm' | undefined; optional?: boolean | undefined; autoFocus?: boolean | undefined; id?: string | undefined; onBlur?: (() => void) | undefined }) {
  const gen = useId(); const id = idProp ?? gen
  const common = { id, value, placeholder, disabled, maxLength, autoFocus, onBlur, 'aria-invalid': error ? true : undefined, 'aria-describedby': error || hint ? `${id}-m` : undefined, className: mono ? 'mono' : undefined }
  return (
    <FieldShell id={id} label={label} hint={maxLength ? <>{hint}{hint ? ' · ' : ''}{value.length}/{maxLength}</> : hint} error={error} optional={optional}>
      <div className={css.input} data-s={disabled ? 'disabled' : error ? 'error' : undefined} data-size={size} data-multi={multiline || undefined}>
        {icon && <I icon={icon} />}
        {multiline ? <textarea {...common} rows={rows} onChange={(e) =>{  onChange(e.target.value) }} /> : <input {...common} type={type} onChange={(e) =>{  onChange(e.target.value) }} />}
        {suffix}
      </div>
    </FieldShell>
  )
}

/**
 * Numeric field. Value is `number | null` (null = empty). Parses on change, validates min/max/step on blur or Enter and shows the reason under the field (an `error` prop overrides it).
 * `unit` is a suffix label, `stepper` adds minus and plus buttons, ArrowUp and ArrowDown step (Shift = x10).
 */
export function NumberField({ label, value, onChange, min, max, step = 1, unit, stepper = true, hint, error, disabled, optional, size, placeholder, width }: { label?: ReactNode | undefined; value: number | null; onChange: (v: number | null) => void; min?: number | undefined; max?: number | undefined; step?: number | undefined; unit?: string | undefined; stepper?: boolean | undefined; hint?: ReactNode | undefined; error?: string | undefined; disabled?: boolean | undefined; optional?: boolean | undefined; size?: 'sm' | undefined; placeholder?: string | undefined; width?: number | undefined }) {
  const t = useLabT(); const id = useId()
  const [text, setText] = useState(value == null ? '' : String(value)); const [msg, setMsg] = useState<string | undefined>()
  useEffect(() => { setText(value == null ? '' : String(value)) }, [value])
  const check = (v: number | null): string | undefined => {
    if (v == null) return optional ? undefined : t('enterNumber')
    if (min != null && v < min) return t('atLeast', { min, unit: unit ? ' ' + unit : '' })
    if (max != null && v > max) return t('atMost', { max, unit: unit ? ' ' + unit : '' })
    return undefined
  }
  const commit = () => { const raw = text.trim(); const v = raw === '' ? null : Number(raw); if (v != null && Number.isNaN(v)) { setMsg(t('numbersOnly')); return } setMsg(check(v)); onChange(v) }
  const bump = (d: number) => { const base = value ?? min ?? 0; let v = Math.round((base + d) * 1e6) / 1e6; if (min != null) v = Math.max(min, v); if (max != null) v = Math.min(max, v); setMsg(undefined); onChange(v) }
  const shown = error ?? msg
  return (
    <FieldShell id={id} label={label} hint={hint} error={shown} optional={optional}>
      <div className={cx(css.input, css.numField)} data-s={disabled ? 'disabled' : shown ? 'error' : undefined} data-size={size} style={width ? { width } : undefined}>
        <input id={id} inputMode="decimal" className={css.tnum} value={text} placeholder={placeholder} disabled={disabled} aria-invalid={shown ? true : undefined} aria-describedby={shown || hint ? `${id}-m` : undefined}
          onChange={(e) => { setText(e.target.value); setMsg(undefined) }} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(); else if (e.key === 'ArrowUp') { e.preventDefault(); bump(step * (e.shiftKey ? 10 : 1)) } else if (e.key === 'ArrowDown') { e.preventDefault(); bump(-step * (e.shiftKey ? 10 : 1)) } }} />
        {unit && <span className={cx(css.tCaption, css.c3)}>{unit}</span>}
        {stepper && <span className={css.numSteps}><IconButton icon={Minus} label={t('decrease')} size="xs" disabled={disabled || (min != null && value != null && value <= min)} onClick={() =>{  bump(-step) }} /><IconButton icon={Plus} label={t('increase')} size="xs" disabled={disabled || (max != null && value != null && value >= max)} onClick={() =>{  bump(step) }} /></span>}
      </div>
    </FieldShell>
  )
}

/** Form section: title, description, optional header actions, fields in `cols` columns (1 or 2; collapses to 1 in narrow panels), optional footer. */
export function FieldGroup({ title, desc, actions, cols = 1, children, footer }: { title?: ReactNode | undefined; desc?: ReactNode | undefined; actions?: ReactNode | undefined; cols?: 1 | 2 | undefined; children: ReactNode; footer?: ReactNode | undefined }) {
  return (
    <section className={css.fgroup}>
      {(title || actions) && <header className={css.fgroupH}><div className={cx(css.col, css.grow)} style={{ minWidth: 0 }}>{title && <h3 className={cx(css.tUi, css.c1)}>{title}</h3>}{desc && <p className={cx(css.tCaption, css.c3)}>{desc}</p>}</div>{actions}</header>}
      <div className={css.fgroupB} data-cols={cols}>{children}</div>
      {footer && <footer className={css.fgroupF}>{footer}</footer>}
    </section>
  )
}

/**
 * Name validation shared by templates, versions, views, files and spaces. Returns the first problem as localized text, or null when the name is valid.
 * @param name Text typed by the user. @param taken Names already used in the same container (compared case-insensitively after trimming). @param t Translator `(zh, en) => string`.
 * @param opts `max` length (default 80) and `illegal` characters (default path and control characters).
 */
export function nameError(name: string, taken: string[], t: LabT, opts?: { max?: number; illegal?: RegExp }  ): string | null {
  const v = name.trim(); const max = opts?.max ?? 80; const bad = opts?.illegal ?? /[\\/:*?"<>|\u0000-\u001f]/
  if (!v) return t('nameEmpty')
  if (v.length > max) return t('nameTooLong', { max })
  const m = v.match(bad); if (m) return t('nameIllegal', { char: m[0] ?? '' })
  if (taken.some(x => x.trim().toLowerCase() === v.toLowerCase())) return t('nameTaken')
  return null
}
