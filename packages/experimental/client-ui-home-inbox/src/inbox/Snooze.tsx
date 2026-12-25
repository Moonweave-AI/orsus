import { useState } from 'react'
import { Dialog, SettingRow, kit, IconAlarmClockOutlineRegular, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { nextReminder, snoozePresets, tomorrowMorning, type InboxTranslate } from './model.ts'
import css from './Inbox.module.css'

/** Props of {@link SnoozeMenu}. */
export interface SnoozeMenuProps {
  /** Epoch milliseconds the presets and the "past time" check count from. */
  readonly now: number
  /** Localized name of the trigger, such as "Snooze" or "Reschedule". */
  readonly label: string
  /** Wake time of an item that is already snoozed; the custom dialog starts there. */
  readonly current?: number | undefined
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
 * Snooze picker: a menu of reminder times and a dialog for a custom date and time.
 * @param props - clock, trigger label, current wake time, translate, and the snooze callback.
 * @returns the trigger with its menu and custom-time dialog.
 */
export function SnoozeMenu({ now, label, current, t, onSnooze }: SnoozeMenuProps) {
  const [custom, setCustom] = useState(false)
  const [value, setValue] = useState('')
  const [initial, setInitial] = useState('')
  const [error, setError] = useState<string>()
  const apply = (): void => {
    const at = new Date(value).getTime()
    if (value === '' || Number.isNaN(at)) { setError(t('chooseADateAndTime')); return }
    if (at <= now) { setError(t('pickATimeInThe')); return }
    setCustom(false)
    onSnooze(at)
  }
  const presets = snoozePresets(now, t)
  const shortcut = nextReminder(now)
  const items: kit.MenuEntry[] = [
    { type: 'label', label: t('remindMe') },
    ...presets.map((preset): kit.MenuEntry => ({
      id: preset.id,
      label: preset.label,
      ...(preset.until === shortcut ? { shortcut: 'H' } : {}),
      onSelect: () => { onSnooze(preset.until) },
    })),
    { type: 'sep' },
    {
      id: 'custom',
      label: t('pickDateAndTime'),
      onSelect: () => {
        const start = localInputValue(current !== undefined && current > now ? current : tomorrowMorning(now))
        setValue(start)
        setInitial(start)
        setError(undefined)
        setCustom(true)
      },
    },
  ]
  return (
    <span className={css.snooze}>
      <kit.Menu align="end" width={208} label={label} items={items}
        trigger={menu => (
          <kit.IconButton ref={menu.ref} icon={IconAlarmClockOutlineRegular} label={label} kbd="H" size="xs"
            aria-expanded={menu['aria-expanded']} onClick={menu.onClick} />
        )} />
      {custom && (
        <Dialog size="sm" title={t('pickReminderTime')} closeLabel={t('close')} onClose={() => { setCustom(false) }} onSubmit={apply}
          dirty={value !== initial}
          discard={{ title: t('discard.title'), body: t('discard.body'), confirm: t('discard.confirm'), cancel: t('discard.keep') }}
          footer={(
            <>
              <Button size="md" variant="ghost" onClick={() => { setCustom(false) }}>{t('cancel')}</Button>
              <Button size="md" variant="primary" kbd="⌘↵" onClick={apply}>{t('snooze')}</Button>
            </>
          )}>
          <SettingRow label={t('remindMeAt')} {...(error === undefined ? {} : { error })}
            control={(
              <input className={css.dateInput} type="datetime-local" data-autofocus value={value} aria-label={t('remindMeAt')}
                aria-invalid={error !== undefined || undefined}
                onChange={(event) => { setValue(event.target.value); setError(undefined) }} />
            )} />
        </Dialog>
      )}
    </span>
  )
}
