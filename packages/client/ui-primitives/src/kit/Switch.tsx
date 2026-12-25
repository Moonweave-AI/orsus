/** Lab Check mark and Switch toggle. */
import { Check as CheckIcon } from 'lucide-react'
import css from './kit.module.css'

/**
 * Render a decorative checkbox mark; the surrounding control carries the checkbox role.
 * @param props.on - whether the mark is filled.
 * @returns the mark element.
 */
export function Check({ on }: { on: boolean }) {
  return <span className={css.check} data-on={on}>{on && <CheckIcon size={12} strokeWidth={2.5} aria-hidden="true" />}</span>
}

/** Props of {@link Switch}. */
export interface SwitchProps {
  checked: boolean
  onChange?: ((value: boolean) => void) | undefined
  /** Accessible name. */
  label: string
  disabled?: boolean | undefined
  size?: 'sm' | undefined
}

/**
 * Render an on/off switch.
 * @param props - state, change handler, accessible name and size.
 * @returns the switch button.
 */
export function Switch({ checked, onChange, label, disabled, size }: SwitchProps) {
  return <button type="button" className={css.switch} role="switch" aria-checked={checked} aria-label={label} data-size={size} disabled={disabled} onClick={() => { onChange?.(!checked) }} />
}
