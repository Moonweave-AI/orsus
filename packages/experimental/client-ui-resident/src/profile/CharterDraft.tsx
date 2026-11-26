import { useEffect, useId, useState, type ReactNode } from 'react'
import { AgentCapabilityEditor, Button, ConflictNotice, Sheet, HoldToConfirm } from '@moonweaveai/dsh-client-ui-primitives'
import type { DraftCharterRequest, DraftCharterResult } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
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

/** Editable field groups shown in a charter draft sheet. */
export type CharterDraftSection = 'all' | 'capabilities' | 'autonomy' | 'runtime'

const EDITOR_TITLES = {
  all: 'draft.title', capabilities: 'draft.capabilitiesTitle', autonomy: 'draft.autonomyTitle', runtime: 'draft.runtimeTitle',
} as const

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
  /** Present the saved draft in Conversation, with the form in a separate sheet. */
  readonly presentation?: 'sheet' | 'conversation' | undefined
  /** Cancel reads and writes before they are admitted if the Conversation's Space lease ends. */
  readonly accessSignal?: AbortSignal | undefined
  /** Limit the sheet to a field group while keeping the existing proposal intact. */
  readonly section?: CharterDraftSection | undefined
}

/**
 * Edit charter fields and store the change as a draft. The applied revision stays in effect until a human approves.
 * @param props - the profile, the Remote port, and the translator.
 * @returns the draft form with its outcome message.
 */
export function CharterDraft({
  profile, port, t, onApplied, onClose, onStaged, openDraft, loadCapabilities, presentation = 'sheet', accessSignal, section = 'all',
}: CharterDraftProps): ReactNode {
  const presetId = useId()
  const [form, setForm] = useState<DraftForm>(() => editableCharter(profile))
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<DraftCharterResult | null>(profile.pendingCharter ?? null)
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState(emptyCapabilityOptions)
  const [catalogFailed, setCatalogFailed] = useState(false)
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  useEffect(() => {
    if (loadCapabilities === undefined || section === 'autonomy' || (presentation === 'conversation' && !open)) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setCatalogFailed(false)
    void loadCapabilities(signal, profile.charter.presetId).then((value) => {
      if (!signal.aborted) {
        setOptions(value)
        setCatalogFailed(value.incomplete === true)
      }
    }, () => {
      if (!signal.aborted) setCatalogFailed(true)
    })
    return () => { controller.abort() }
  }, [loadCapabilities, catalogAttempt, profile.charter.presetId, accessSignal, presentation, open, section])
  const [failure, setFailure] = useState<FailureMessage | null>(null)
  const selectedPreset = options.presets?.find(preset => preset.id === form.presetId)
  const presetChoices = options.presets?.filter(preset => preset.id === form.presetId
    || form.capabilities.plugins.every(plugin => preset.plugins.includes(plugin))) ?? []
  const appliedPresetId = profile.charter.presetId
  const capabilityOptions = selectedPreset === undefined ? options : {
    ...options, plugins: selectedPreset.plugins.map(id => ({ id, label: id })),
  }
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
      const request = {
        residentId: profile.residentId,
        proposalId: saved.proposalId,
        approvalId: saved.approvalId,
      }
      const result = await (accessSignal === undefined
        ? port.applyCharterProposal(request)
        : port.applyCharterProposal(request, accessSignal))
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
      const request = {
        residentId: profile.residentId, baseRevision: profile.revision, patch, reason: form.reason.trim(),
      }
      const result = await (accessSignal === undefined ? port.draftCharter(request) : port.draftCharter(request, accessSignal))
      if (result.ok) {
        setSaved(result.value)
        setForm({ ...form, reason: '' })
        if (presentation === 'conversation') setOpen(false)
        if (result.value.approvalId !== undefined) onStaged?.()
      } else setFailure(failureMessage(result.error))
    } catch (_error) {
      setFailure({ key: 'error.transport' })
    } finally {
      setBusy(false)
    }
  }
  const review = saved === null ? null : <>
    <p className={css.notice} role="status">{t(saved.approvalId === undefined ? 'draft.savedNoInbox' : 'draft.saved', { id: saved.proposalId, revision: profile.revision })}</p>
    {patch !== null && <CharterChanges profile={profile} patch={patch} t={t} />}
    {saved.approvalId !== undefined && port.applyCharterProposal !== undefined
      && <HoldToConfirm label={t('draft.apply')} disabled={busy} onConfirm={() => { void applyDraft() }} />}
  </>
  const close = (): void => {
    if (busy) return
    if (presentation === 'sheet') onClose?.()
    else {
      setOpen(false)
      setSaved(profile.pendingCharter ?? null)
      setForm(editableCharter(profile))
      setFailure(null)
    }
  }
  const editor = (
    <Sheet open title={t(EDITOR_TITLES[section])} closeLabel={t('facts.cancel')} onClose={close}>
      <form className={css.form} onSubmit={(event) => { event.preventDefault(); void submit() }}>
        {presentation === 'sheet' && review}
        {section === 'all' && <><label className={css.field}>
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
        </label></>}
        {(section === 'all' || section === 'autonomy') && <fieldset className={css.levels}>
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
        </fieldset>}
        {section === 'all' && <fieldset className={css.levels}>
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
        </fieldset>}
        {(section === 'all' || section === 'runtime') && <div className={css.field}>
          <label htmlFor={presetId}>{t('charter.preset')}</label>
          <select id={presetId} aria-describedby={`${presetId}-help`} className={css.input} value={form.presetId}
            disabled={busy || (form.presetId === appliedPresetId && presetChoices.every(preset => preset.id === form.presetId))}
            onChange={(event) => { edit({ presetId: event.target.value }) }}>
            {!presetChoices.some(preset => preset.id === appliedPresetId) && <option value={appliedPresetId}>{appliedPresetId}</option>}
            {selectedPreset === undefined && form.presetId !== appliedPresetId && <option value={form.presetId}>{form.presetId}</option>}
            {presetChoices.map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
          </select>
          <small id={`${presetId}-help`} className={css.secondary}>{t('config.compatiblePresets')}</small>
        </div>}
        {(section === 'all' || section === 'capabilities') && <AgentCapabilityEditor
          value={form.capabilities}
          options={capabilityOptions}
          labels={{ model: t('capabilities.model'), systemPrompt: t('capabilities.prompt'), skills: t('capabilities.skills'),
            mcpServers: t('capabilities.mcp'), plugins: t('capabilities.plugins'), empty: t('capabilities.empty') }}
          disabled={busy}
          onChange={(capabilities) => { edit({ capabilities }) }}
        />}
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
        <div className={css.actions}>
          {openDraft !== undefined && <button type="button" className={css.button} disabled={busy} onClick={() => {
            openDraft(t('draft.nativePrompt', {
              name: profile.name, role: profile.charter.role?.title ?? t('charter.none'), purpose: form.purpose, responsibilities: form.accountabilities,
            }), profile.charter.presetId)
          }}>{t('draft.native')}</button>}
          <button type="submit" className={css.primaryButton} disabled={busy || saved !== null || patch === null || !validReason(form.reason)}>{t('draft.submit')}</button>
        </div>
      </form>
    </Sheet>
  )
  if (presentation === 'sheet') return editor
  return <section className={css.creatorReview} aria-label={t('draft.creatorTitle', { name: profile.name })}>
    <header className={css.sectionHead}>
      <h3 className={css.heading}>{t('draft.creatorTitle', { name: profile.name })}</h3>
      <span className={css.secondary}>{t('profile.revision', { revision: profile.revision })}</span>
      <Button variant="outline" size="sm" disabled={busy || open} onClick={() => { setOpen(true) }}>{t('charter.edit')}</Button>
    </header>
    {!open && review}
    {!open && failure !== null && <Failure t={t} message={failure} />}
    {open && editor}
  </section>
}

function editableCharter(profile: ResidentProfileView): DraftForm {
  const proposal = profile.pendingCharter
  if (proposal === undefined) return initialDraft(profile)
  return {
    ...initialDraft({ ...profile, charter: proposal.charter, autonomy: proposal.charter.autonomy }),
    reason: proposal.reason,
  }
}

function CharterChanges({ profile, patch, t }: {
  readonly profile: ResidentProfileView
  readonly patch: DraftCharterRequest['patch']
  readonly t: ProfileTranslate
}): ReactNode {
  const { charter, autonomy } = profile
  const changes: { label: string; before: string; after: string }[] = []
  const compare = (label: string, before: string, after: string): void => {
    if (before !== after) changes.push({ label, before, after })
  }
  if (patch.purpose !== undefined) compare(t('draft.purpose'), charter.purpose, patch.purpose)
  if (patch.presetId !== undefined) compare(t('charter.preset'), charter.presetId, patch.presetId)
  if (patch.accountabilities !== undefined) compare(t('draft.accountabilities'), charter.accountabilities.join('\n'), patch.accountabilities.join('\n'))
  if (patch.budget !== undefined) {
    compare(t('draft.costLimit'), String(charter.budget.dailyCostLimitUsd ?? ''), String(patch.budget.dailyCostLimitUsd ?? ''))
    compare(t('draft.tokenLimit'), String(charter.budget.dailyTokenLimit ?? ''), String(patch.budget.dailyTokenLimit ?? ''))
  }
  if (patch.autonomy !== undefined) {
    for (const action of ACTION_CLASSES) compare(t(`autonomy.class.${action}`), t(`level.${autonomy[action]}`), t(`level.${patch.autonomy[action]}`))
  }
  if (patch.capabilities !== undefined) {
    const before = charter.capabilities
    const after = patch.capabilities
    compare(t('capabilities.model'), before?.model ?? '', after.model)
    compare(t('capabilities.prompt'), before?.systemPrompt ?? '', after.systemPrompt)
    compare(t('capabilities.skills'), before?.skills.join('\n') ?? '', after.skills.join('\n'))
    compare(t('capabilities.mcp'), before?.mcpServers.join('\n') ?? '', after.mcpServers.join('\n'))
    compare(t('capabilities.plugins'), before?.plugins.join('\n') ?? '', after.plugins.join('\n'))
  }
  return <section className={css.draftReview} aria-label={t('draft.review')}>
    <h3 className={css.heading}>{t('draft.review')}</h3>
    {changes.map(({ label, before, after }) => <div key={label}>
      <h4 className={css.heading}>{label}</h4>
      <dl>
        <div><dt>{t('draft.before')}</dt><dd>{before || t('charter.none')}</dd></div>
        <div><dt>{t('draft.after')}</dt><dd>{after || t('charter.none')}</dd></div>
      </dl>
    </div>)}
  </section>
}
