/** Three-stop autonomy control for one plugin: read, ask before writing, write. */

import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { AgentPluginPermission } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { ProfileTranslate } from '../profile/model.ts'
import { PERMISSION_ORDER } from './values.ts'
import css from './PermissionDial.module.css'

/**
 * Render the dial as a radio group. Arrow keys move to the next stop the plugin offers; a stop it does not offer is
 * disabled.
 * @param props - accessible name, selected level, offered levels, and change handler.
 * @returns the dial.
 */
export function PermissionDial({ label, value, choices, disabled = false, onChange, t }: {
  readonly label: string
  readonly value: AgentPluginPermission
  /** Levels the plugin offers, plus the level the agent already holds. */
  readonly choices: readonly AgentPluginPermission[]
  readonly disabled?: boolean
  readonly onChange: (level: AgentPluginPermission) => void
  readonly t: ProfileTranslate
}): ReactNode {
  const stops = useRef(new Map<AgentPluginPermission, HTMLButtonElement>())
  const offered = PERMISSION_ORDER.filter(level => level === value || choices.includes(level))
  const move = (event: KeyboardEvent, step: number): void => {
    event.preventDefault()
    const next = offered[offered.indexOf(value) + step]
    if (next === undefined) return
    onChange(next)
    stops.current.get(next)?.focus()
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') move(event, 1)
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') move(event, -1)
  }
  return (
    <div className={css.dial} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {PERMISSION_ORDER.map(level => (
        <button key={level} type="button" role="radio" className={css.stop} data-level={level}
          aria-checked={level === value} tabIndex={level === value ? 0 : -1}
          disabled={disabled || !offered.includes(level)}
          ref={(element) => { if (element === null) stops.current.delete(level); else stops.current.set(level, element) }}
          onClick={() => { onChange(level) }}>
          <span className={css.dot} aria-hidden="true" />
          <span>{t(`permission.${level}`)}</span>
        </button>
      ))}
    </div>
  )
}
