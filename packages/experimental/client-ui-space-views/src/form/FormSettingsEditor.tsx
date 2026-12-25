/** Edit saved form controls using options supplied by the authorized Host. */
import { useState, type FormEvent, type ReactNode } from 'react'
import { Button, Checkbox, Select } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import { writableFormFields } from './model.ts'
import type { FORM_NS } from './locales.ts'
import css from './FormView.module.css'
import type { FormEditor, FormField, FormSettings, SubmitterPolicy } from './types.ts'

/** Editor inputs shared with the saved form renderer. */
export interface FormSettingsEditorProps extends PropsLocale<typeof FORM_NS> {
  readonly load: () => Promise<FormEditor | null>
  readonly save: (settings: FormSettings) => Promise<FormSettings | null>
  readonly properties: readonly FormField[]
  readonly onSaved: (settings: FormSettings) => void
}

/**
 * Load and edit the saved form when the caller has Host write access.
 * @param props - editor calls, database properties, and translator.
 * @returns settings controls.
 */
export function FormSettingsEditor({ load, save, properties, t, onSaved }: FormSettingsEditorProps): ReactNode {
  const [status, setStatus] = useState<'idle' | 'busy' | 'unavailable' | 'failed' | 'saved'>('idle')
  const [editor, setEditor] = useState<FormEditor | null>(null)
  const busy = status === 'busy'
  const fields = writableFormFields(properties)
  const settings = editor?.settings
  const update = (patch: Partial<FormSettings>): void => {
    setEditor(value => value === null ? null : { ...value, settings: { ...value.settings, ...patch } })
  }
  const open = async (): Promise<void> => {
    setStatus('busy')
    try {
      const next = await load()
      setEditor(next)
      setStatus(next === null ? 'unavailable' : 'idle')
    } catch (_error: unknown) {
      setStatus('unavailable')
    }
  }
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (settings === undefined || busy) return
    setStatus('busy')
    try {
      const saved = await save(settings)
      if (saved === null) {
        setStatus('failed')
        return
      }
      onSaved(saved)
      setEditor(null)
      setStatus('saved')
    } catch (_error: unknown) {
      setStatus('failed')
    }
  }
  if (editor === null || settings === undefined) {
    return <div className={css.settingsEntry}>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => { void open() }}>{t('form.editSettings')}</Button>
      {status === 'unavailable' ? <p role="status">{t('form.settingsUnavailable')}</p> : null}
      {status === 'saved' ? <p role="status">{t('form.settingsSaved')}</p> : null}
    </div>
  }
  return <form className={css.form} aria-label={t('form.editSettings')} onSubmit={(event) => { void submit(event) }}>
    <div className={css.field}>
      <span>{t('form.submitter')}</span>
      <Select
        ariaLabel={t('form.submitter')}
        placeholder={t('form.submitter')}
        value={settings.submitter}
        disabled={busy}
        options={[
          { id: 'members', label: t('form.policy.members') },
          { id: 'guests', label: t('form.policy.guests') },
          { id: 'public-link', label: t('form.policy.publicLink') },
        ]}
        onChange={(id) => { update({ submitter: id as SubmitterPolicy }) }}
      />
    </div>
    <fieldset disabled={busy}>
      <legend>{t('form.settingsFields')}</legend>
      {fields.map(field => <Checkbox key={field.id} className={css.check} label={field.name}
        checked={settings.fields.includes(field.id)} disabled={busy}
        onChange={(checked) => { update({ fields: toggle(settings.fields, field.id, checked) }) }} />)}
    </fieldset>
    <fieldset disabled={busy}>
      <legend>{t('form.settingsRules')}</legend>
      {editor.rules.map(rule => <Checkbox key={rule.id} className={css.check} label={rule.name}
        checked={settings.onSubmit.includes(rule.id)} disabled={busy}
        onChange={(checked) => { update({ onSubmit: toggle(settings.onSubmit, rule.id, checked) }) }} />)}
      {editor.rules.length === 0 ? <p>{t('form.noRules')}</p> : null}
    </fieldset>
    <div className={css.actions}>
      <Button size="sm" variant="secondary" type="submit" disabled={busy}>{t('form.saveSettings')}</Button>
      <Button size="sm" disabled={busy} onClick={() => { setEditor(null); setStatus('idle') }}>{t('form.closeSettings')}</Button>
    </div>
    {status === 'failed' ? <p role="status">{t('form.settingsFailed')}</p> : null}
  </form>
}

function toggle(current: readonly string[], id: string, included: boolean): readonly string[] {
  return included ? [...current, id] : current.filter(value => value !== id)
}
