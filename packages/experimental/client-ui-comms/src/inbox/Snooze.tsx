import { useState } from 'react'
import { Dialog, lab, IconAlarmClockOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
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
 * Snooze picker: Lab menu with presets plus a modal dialog for custom date and time.
 * @param props - clock, trigger label, translate, and the snooze callback.
 * @returns the trigger with its menu and custom-time dialog.
 */
export function SnoozeMenu({ now, label, t, onSnooze }: SnoozeMenuProps) {
  const [custom, setCustom] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string>()
  const choose = (until: number): void => {
    setCustom(false)
    onSnooze(until)
  }
  const apply = (): void => {
    const at = new Date(value).getTime()
    if (value === '' || Number.isNaN(at)) { setError(t('chooseADateAndTime')); return }
    if (at <= now) { setError(t('pickATimeInThe')); return }
    choose(at)
  }
  const presets = snoozePresets(now, t)
  const items: lab.MenuEntry[] = [
    { type: 'label', label: t('remindMe') },
    ...presets.map((preset, idx): lab.MenuEntry => ({
      id: preset.id,
      label: preset.label,
      ...(idx === 0 ? { shortcut: 'H' } : {}),
      onSelect: () => { choose(preset.until) },
    })),
    { type: 'sep' },
    {
      id: 'custom',
      label: t('pickDateAndTime'),
      onSelect: () => {
        setValue(localInputValue(now + 86_400_000))
        setError(undefined)
        setCustom(true)
      },
    },
  ]
  return (
    <span className={css.snooze}>
      <lab.Menu align="end" width={224} label={label} items={items}
        trigger={menu => (
          <lab.IconButton ref={menu.ref} icon={IconAlarmClockOutlineRegular} label={label} size="xs"
            aria-expanded={menu['aria-expanded']} onClick={menu.onClick} />
        )} />
      {custom && (
        <Dialog size="sm" title={t('pickDateAndTime')} closeLabel={t('close')} onClose={() => { setCustom(false) }}
          footer={(
            <>
              <lab.Button size="sm" v="ghost" onClick={() => { setCustom(false) }}>{t('cancel')}</lab.Button>
              <lab.Button size="sm" v="primary" onClick={apply}>{t('snooze')}</lab.Button>
            </>
          )}>
          <form className={css.snoozeCustom} onSubmit={(event) => { event.preventDefault(); apply() }}>
            <lab.Field label={t('remindMeAt')} {...(error === undefined ? {} : { error })}>
              <input className={css.dateInput} type="datetime-local" value={value}
                onChange={(event) => { setValue(event.target.value); setError(undefined) }} />
            </lab.Field>
          </form>
        </Dialog>
      )}
    </span>
  )
}
