/** Switch, Checkbox, Radio, RadioCard, RadioGroup: real primitives where they exist, native radios styled in ds. */
import { useId, type ReactNode } from 'react'
import { Switch as PrimSwitch } from '@prim/Switch.tsx'
import { Checkbox as PrimCheckbox } from '@prim/Checkbox.tsx'
import { cx } from './cx.ts'
import css from './Controls.module.css'

/**
 * Switch with an optional visible label and description to its side.
 * @param props.label - accessible name (also shown unless `hideLabel`).
 * @param props.description - supporting text under the label.
 */
export function Switch({ checked, onChange, label, description, hideLabel = false, disabled, title, className }: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  description?: string | undefined
  hideLabel?: boolean
  disabled?: boolean | undefined
  title?: string | undefined
  className?: string | undefined
}) {
  const sw = <PrimSwitch checked={checked} onChange={onChange} label={label} {...(disabled !== undefined && { disabled })} {...(title !== undefined && { title })} />
  if (hideLabel) return <span className={className}>{sw}</span>
  return (
    <span className={cx(css.switchRow, disabled && css.disabled, className)}>
      <span className={css.text}>
        <span className={css.label} onClick={() => { if (disabled !== true) onChange(!checked) }}>{label}</span>
        {description !== undefined && <span className={css.desc}>{description}</span>}
      </span>
      {sw}
    </span>
  )
}

/** Checkbox (real primitive). `hideLabel` keeps the label as the accessible name only. */
export function Checkbox({ hideLabel = false, className, ...props }: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
  title?: string | undefined
  hideLabel?: boolean
  className?: string | undefined
}) {
  return <PrimCheckbox {...props} className={cx(hideLabel && css.hideLabel, className)} />
}

/** Props shared by Radio and RadioCard. */
export interface RadioProps {
  name: string
  value: string
  checked: boolean
  onChange: (value: string) => void
  label: string
  description?: string | undefined
  disabled?: boolean | undefined
  icon?: ReactNode
  className?: string | undefined
}

/** Native radio with a drawn dot. */
export function Radio({ name, value, checked, onChange, label, description, disabled, className }: RadioProps) {
  const id = useId()
  return (
    <label className={cx(css.radio, disabled && css.disabled, className)} htmlFor={id}>
      <input id={id} type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={() => { onChange(value) }} />
      <span className={css.text}>
        <span className={css.label}>{label}</span>
        {description !== undefined && <span className={css.desc}>{description}</span>}
      </span>
    </label>
  )
}

/** Radio presented as a selectable card (plan, role and scope choices). */
export function RadioCard({ name, value, checked, onChange, label, description, disabled, icon, className }: RadioProps) {
  const id = useId()
  return (
    <label className={cx(css.card, checked && css.cardChecked, disabled && css.disabled, className)} htmlFor={id}>
      <input id={id} className={css.cardInput} type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={() => { onChange(value) }} />
      {icon !== undefined && <span className={css.cardIcon} aria-hidden="true">{icon}</span>}
      <span className={css.text}>
        <span className={css.label}>{label}</span>
        {description !== undefined && <span className={css.desc}>{description}</span>}
      </span>
      <span className={css.dot} aria-hidden="true" />
    </label>
  )
}

/** A labelled group of radios or radio cards; arrow keys move selection natively. */
export function RadioGroup({ name, label, value, onChange, options, appearance = 'plain', orientation = 'vertical', className }: {
  name: string
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly { value: string; label: string; description?: string; icon?: ReactNode; disabled?: boolean }[]
  appearance?: 'plain' | 'card'
  orientation?: 'vertical' | 'horizontal'
  className?: string
}) {
  const Item = appearance === 'card' ? RadioCard : Radio
  return (
    <div role="radiogroup" aria-label={label} className={cx(css.group, orientation === 'horizontal' && css.horizontal, appearance === 'card' && css.cards, className)}>
      {options.map(o => <Item key={o.value} name={name} value={o.value} checked={value === o.value} onChange={onChange} label={o.label} description={o.description} icon={o.icon} disabled={o.disabled} />)}
    </div>
  )
}
