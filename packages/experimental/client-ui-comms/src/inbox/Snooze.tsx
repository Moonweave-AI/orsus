import { useState } from 'react'
import { lab, IconAlarmClockOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import { snoozePresets, type InboxTranslate } from './model.ts'
import css from './Inbox.module.css'

/** Props of {@link SnoozeMenu}. */
export interface SnoozeMenuProps {
  /** Epoch milliseconds the presets and the "past time" check count from. */
  readonly now: number
  /** Localized name of the trigger, such as "Snooze" or "Reschedule". */
  readonly label: string
  readonly t: InboxTranslate
  /** Called with the epoch milliseconds the item returns. */
  readonly onSnooze: (until: number) => void
}

/** Value of a `datetime-local` input for an instant, in local time. */
function localInputValue(at: number): string {
  const date = new Date(at)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

/**
 * Snooze picker: preset times plus a date and time field that rejects times that are not in the future.
 * @param props - clock, trigger label, translate, and the snooze callback.
 * @returns the trigger with its popup.
 */
export function SnoozeMenu({ now, label, t, onSnooze }: SnoozeMenuProps) {
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string>()
  const choose = (until: number): void => {
    setOpen(false)
    setCustom(false)
    onSnooze(until)
  }
  const apply = (): void => {
    const at = new Date(value).getTime()
    if (value === '' || Number.isNaN(at)) { setError(t('chooseADateAndTime')); return }
    if (at <= now) { setError(t('pickATimeInThe')); return }
    choose(at)
  }
  return (
    <span className={css.snooze}>
      <lab.IconButton icon={IconAlarmClockOutlineRegular} label={label} size="xs" aria-expanded={open}
        onClick={() => { setOpen(!open); setCustom(false) }} />
      {open && (
        <div className={css.snoozePop} role="menu" aria-label={label}>
          <div className={css.snoozeHead}>{t('remindMe')}</div>
          {snoozePresets(now, t).map(preset => (
            <button key={preset.id} type="button" role="menuitem" className={css.menuItem}
              onClick={() => { choose(preset.until) }}>{preset.label}</button>
          ))}
          <button type="button" role="menuitem" className={css.menuItem}
            onClick={() => { setValue(localInputValue(now + 86_400_000)); setError(undefined); setCustom(true) }}>
            {t('pickDateAndTime')}
          </button>
          {custom && (
            <form className={css.snoozeCustom} onSubmit={(event) => { event.preventDefault(); apply() }}>
              <lab.Field label={t('remindMeAt')} {...(error === undefined ? {} : { error })}>
                <input className={css.dateInput} type="datetime-local" value={value}
                  onChange={(event) => { setValue(event.target.value); setError(undefined) }} />
              </lab.Field>
              <lab.Button size="sm" v="primary" type="submit">{t('snooze')}</lab.Button>
            </form>
          )}
        </div>
      )}
    </span>
  )
}
