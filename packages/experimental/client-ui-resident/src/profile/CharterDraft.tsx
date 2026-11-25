import { useEffect, useState, type ReactNode } from 'react'
import { AgentCapabilityEditor, ConflictNotice, Sheet, HoldToConfirm } from '@moonweaveai/dsh-client-ui-primitives'
import type { DraftCharterResult } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import { emptyCapabilityOptions, type LoadCapabilityOptions } from '../client/capability-options.ts'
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
  /** Open a Workspace draft conversation with the current role and responsibilities. */
  readonly openDraft?: ((prompt: string, presetId: string) => void) | undefined
  /** Host-backed editor choices. */
  readonly loadCapabilities?: LoadCapabilityOptions | undefined
  /** Cancel editing while the current charter remains active. */
  readonly onClose?: (() => void) | undefined
  /** Called when the Host stores a draft linked to an Inbox approval. */
  readonly onStaged?: (() => void) | undefined
  /** Called after a staged charter proposal is applied so the profile refreshes. */
  readonly onApplied?: (() => void) | undefined
}

/**
 * Edit charter fields and store the change as a draft. The applied revision stays in effect until a human approves.
 * @param props - the profile, the Remote port, and the translator.
 * @returns the draft form with its outcome message.
 */
export function CharterDraft({
  profile, port, t, onApplied, onClose, onStaged, openDraft, loadCapabilities,
}: CharterDraftProps): ReactNode {
  const [form, setForm] = useState<DraftForm>(() => {
    const proposal = profile.pendingCharter
    if (proposal === undefined) return initialDraft(profile)
    return {
      ...initialDraft({ ...profile, charter: proposal.charter, autonomy: proposal.charter.autonomy }),
      reason: proposal.reason,
    }
  })
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<DraftCharterResult | null>(profile.pendingCharter ?? null)
  const [options, setOptions] = useState(emptyCapabilityOptions)
  const [catalogFailed, setCatalogFailed] = useState(false)
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  useEffect(() => {
    if (loadCapabilities === undefined) return
    const controller = new AbortController()
    setCatalogFailed(false)
    void loadCapabilities(controller.signal, profile.charter.presetId).then((value) => {
      if (!controller.signal.aborted) {
        setOptions(value)
        setCatalogFailed(value.incomplete === true)
      }
    }, () => {
      if (!controller.signal.aborted) setCatalogFailed(true)
    })
    return () => { controller.abort() }
  }, [loadCapabilities, catalogAttempt, profile.charter.presetId])
  const [failure, setFailure] = useState<FailureMessage | null>(null)
  const patch = draftPatch(profile, form)
  // Typing a reason keeps a saved draft saved: resubmitting needs a charter field to change, so one edit is never stored twice.
  const edit = (change: Partial<DraftForm>): void => {
    setForm(previous => ({ ...previous, ...change }))
    if (change.reason === undefined) {
      setSaved(null)
    }
  }
  const chooseLevel = (action: ActionClass, value: string): void => {
    edit({ autonomy: { ...form.autonomy, [action]: levelOf(value) } })
  }
  const applyDraft = async (): Promise<void> => {
    if (saved?.approvalId === undefined || port.applyCharterProposal === undefined || busy) return
    setBusy(true); setFailure(null)
    try {
      const result = await port.applyCharterProposal({
        residentId: profile.residentId,
        proposalId: saved.proposalId,
        approvalId: saved.approvalId,
      })
      if (result.ok) {
        setSaved(null)
        onApplied?.()
      } else setFailure(failureMessage(result.error))
    } catch (_error) {
      setFailure({ key: 'error.transport' })
    } finally {
      setBusy(false)
    }
  }
  const submit = async (): Promise<void> => {
    if (patch === null || saved !== null || busy || !validReason(form.reason)) return
    setBusy(true); setFailure(null); setSaved(null)
    try {
      const result = await port.draftCharter({
        residentId: profile.residentId, baseRevision: profile.revision, patch, reason: form.reason.trim(),
      })
      if (result.ok) {
        setSaved(result.value)
        setForm(previous => ({ ...previous, reason: '' }))
        if (result.value.approvalId !== undefined) onStaged?.()
      } else setFailure(failureMessage(result.error))
    } catch (_error) {
      setFailure({ key: 'error.transport' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet open title={t('draft.title')} closeLabel={t('facts.cancel')} onClose={() => { if (!busy) onClose?.() }}>
      <form className={css.form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <label className={css.field}>
          <span>{t('draft.purpose')}</span>
          <textarea data-modal-autofocus className={css.input} value={form.purpose}
            onChange={(event) => { edit({ purpose: event.target.value }) }} />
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
        <AgentCapabilityEditor
          value={form.capabilities}
          options={options}
          labels={{ model: t('capabilities.model'), systemPrompt: t('capabilities.prompt'), skills: t('capabilities.skills'),
            mcpServers: t('capabilities.mcp'), plugins: t('capabilities.plugins'), empty: t('capabilities.empty') }}
          disabled={busy}
          onChange={(capabilities) => { edit({ capabilities }) }}
        />
        {catalogFailed && <p role="alert">{t('capabilities.unavailable')} <button type="button" onClick={() => { setCatalogAttempt(value => value + 1) }}>{t('profile.retry')}</button></p>}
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
        {failure?.key === 'error.conflict' && onApplied !== undefined
          ? <ConflictNotice title={t('draft.conflict')} body={t(failure.key, failure.params)}
            reloadLabel={t('draft.reload')} keepLabel={t('draft.keepEditing')}
            onReload={onApplied} onKeepMine={() => { setFailure(null) }} />
          : failure !== null && <Failure t={t} message={failure} />}
        {saved === null ? null : <p className={css.notice} role="status">{t(saved.approvalId === undefined ? 'draft.savedNoInbox' : 'draft.saved', { id: saved.proposalId, revision: profile.revision })}</p>}
        <div className={css.actions}>
          {openDraft !== undefined && <button type="button" className={css.button} disabled={busy} onClick={() => {
            openDraft(t('draft.nativePrompt', {
              name: profile.name, role: profile.charter.role.title, purpose: form.purpose, responsibilities: form.accountabilities,
            }), profile.charter.presetId)
          }}>{t('draft.native')}</button>}
          <button type="submit" className={css.primaryButton} disabled={busy || saved !== null || patch === null || !validReason(form.reason)}>{t('draft.submit')}</button>
          {saved?.approvalId !== undefined && port.applyCharterProposal !== undefined
            && <HoldToConfirm label={t('draft.apply')} disabled={busy} onConfirm={() => { void applyDraft() }} />}
        </div>
      </form>
    </Sheet>
  )
}
