import { useState, type ReactNode } from 'react'
import type { ActionClass } from '@moonweaveai/dsh-experimental-resident/types'
import type { ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { ResidentProfilePort } from '../client/port.ts'
import { Failure } from './Failure.tsx'
import {
  ACTION_CLASSES, draftPatch, failureMessage, initialDraft, levelChoices, levelOf, MAX_REASON_LENGTH, validReason,
  type DraftForm, type FailureMessage, type ProfileTranslate,
} from './model.ts'
import css from './ResidentProfile.module.css'

/** Props of the charter draft section. */
export interface CharterDraftProps {
  /** Profile the draft starts from; its revision is the draft's base revision. */
  readonly profile: ResidentProfileView
  /** Remote port. */
  readonly port: ResidentProfilePort
  /** Translator. */
  readonly t: ProfileTranslate
}

/**
 * Edit charter fields and store the change as a draft. The applied revision stays in effect until a human approves.
 * @param props - the profile, the Remote port, and the translator.
 * @returns the draft form with its outcome message.
 */
export function CharterDraft({ profile, port, t }: CharterDraftProps): ReactNode {
  const [form, setForm] = useState<DraftForm>(() => initialDraft(profile))
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const [failure, setFailure] = useState<FailureMessage | null>(null)
  const patch = draftPatch(profile, form)
  // Typing a reason keeps a saved draft saved: resubmitting needs a charter field to change, so one edit is never stored twice.
  const edit = (change: Partial<DraftForm>): void => {
    setForm(previous => ({ ...previous, ...change }))
    if (change.reason === undefined) setSaved(null)
  }
  const chooseLevel = (action: ActionClass, value: string): void => {
    edit({ autonomy: { ...form.autonomy, [action]: levelOf(value) } })
  }
  const submit = async (): Promise<void> => {
    if (patch === null || saved !== null) return
    setBusy(true); setFailure(null); setSaved(null)
    try {
      const result = await port.draftCharter({
        residentId: profile.residentId, baseRevision: profile.revision, patch, reason: form.reason.trim(),
      })
      if (result.ok) {
        setSaved(result.value.proposalId)
        setForm(previous => ({ ...previous, reason: '' }))
      } else setFailure(failureMessage(result.error))
    } catch {
      setFailure({ key: 'error.transport' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={css.section} aria-labelledby="resident-draft">
      <h3 id="resident-draft" className={css.heading}>{t('draft.title')}</h3>
      <form className={css.form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <label className={css.field}>
          <span>{t('draft.purpose')}</span>
          <textarea className={css.input} value={form.purpose} onChange={(event) => { edit({ purpose: event.target.value }) }} />
        </label>
        <label className={css.field}>
          <span>{t('draft.accountabilities')}</span>
          <textarea
            className={css.input}
            value={form.accountabilities}
            onChange={(event) => { edit({ accountabilities: event.target.value }) }}
          />
        </label>
        <fieldset className={css.levels}>
          <legend>{t('draft.autonomy')}</legend>
          {ACTION_CLASSES.map(action => (
            <label key={action} className={css.field}>
              <span>{t(`autonomy.class.${action}`)}</span>
              <select
                className={css.input}
                value={form.autonomy[action]}
                onChange={(event) => { chooseLevel(action, event.target.value) }}
              >
                {levelChoices(action).map(level => <option key={level} value={level}>{t(`level.${level}`)}</option>)}
              </select>
            </label>
          ))}
        </fieldset>
        <fieldset className={css.levels}>
          <legend>{t('summary.budget')}</legend>
          <label className={css.field}>
            <span>{t('draft.costLimit')}</span>
            <input type="number" min="0" step="any" className={css.input} value={form.costLimit}
              onChange={(event) => { edit({ costLimit: event.target.value }) }} />
          </label>
          <label className={css.field}>
            <span>{t('draft.tokenLimit')}</span>
            <input type="number" min="0" step="1" className={css.input} value={form.tokenLimit}
              onChange={(event) => { edit({ tokenLimit: event.target.value }) }} />
          </label>
        </fieldset>
        <label className={css.field}>
          <span>{t('draft.reason')}</span>
          <textarea
            className={css.input}
            value={form.reason}
            maxLength={MAX_REASON_LENGTH}
            onChange={(event) => { edit({ reason: event.target.value }) }}
          />
        </label>
        {patch === null ? <p className={css.empty}>{t('draft.unchanged')}</p> : null}
        {failure === null ? null : <Failure t={t} message={failure} />}
        {saved === null ? null : <p className={css.notice} role="status">{t('draft.saved', { id: saved, revision: profile.revision })}</p>}
        <div className={css.actions}>
          <button type="submit" className={css.primaryButton} disabled={busy || saved !== null || patch === null || !validReason(form.reason)}>{t('draft.submit')}</button>
        </div>
      </form>
    </section>
  )
}
