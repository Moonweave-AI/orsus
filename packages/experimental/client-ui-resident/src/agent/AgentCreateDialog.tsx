/** The agent creation dialog: name and role, model and system prompt, then plugin permissions. */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Button, Input, Modal } from '@moonweaveai/dsh-client-ui-primitives'
import type { ModelChoices, ResidentProfilePort, ResidentRolePort } from '../client/port.ts'
import type { ProfileTranslate } from '../profile/model.ts'
import { Failure } from '../profile/Failure.tsx'
import { ModelPromptFields, PluginPermissionFields } from './AgentConfigEditor.tsx'
import type { AgentDrafts } from './drafts.ts'
import type { ResolveText } from './names.ts'
import { MAX_NAME_LENGTH } from './values.ts'
import { useChoices } from './use-choices.ts'
import { useRead } from './use-read.ts'
import { vacantRoles } from './roles.ts'
import css from './AgentCreateDialog.module.css'

/** Services of the creation dialog. */
export interface AgentCreateDialogProps {
  readonly port: ResidentProfilePort
  /** Organization chart calls; without them no role can be chosen here. */
  readonly roles?: ResidentRolePort | undefined
  readonly drafts: AgentDrafts
  readonly loadModels: () => Promise<ModelChoices>
  readonly resolveText: ResolveText
  /** Show the model provider settings; the draft is kept while the dialog is closed. */
  readonly openModelSettings?: (() => void) | undefined
  /** Space access lifetime; reads stop when it ends. */
  readonly accessSignal?: AbortSignal | undefined
  /** Close the dialog without discarding the draft. */
  readonly onClose: () => void
  /** Show an agent: the new one, or the stored agent of an unfinished creation. */
  readonly showAgent: (residentId: string) => void
  readonly t: ProfileTranslate
}

const STEPS = ['identity', 'brain', 'access'] as const

/**
 * Render the three-step creation dialog. Its fields and request id live in the draft owner, so closing the dialog and
 * opening it again resumes the same creation; an unconfirmed request reopens on the last step with its fields locked.
 * @param props - Remote ports, draft owner, and navigation.
 * @returns the dialog, or a read-only notice inside it for a viewer who cannot manage agents.
 */
export function AgentCreateDialog({
  port, roles, drafts, loadModels, resolveText, openModelSettings, accessSignal, onClose, showAgent, t,
}: AgentCreateDialogProps): ReactNode {
  const subscribe = useCallback((listener: () => void) => drafts.creation.subscribe(listener), [drafts])
  const creation = useSyncExternalStore(subscribe, () => drafts.creation.getSnapshot())
  const readRoster = useCallback((signal: AbortSignal) => port.listRoster(signal), [port])
  const roster = useRead(readRoster, accessSignal)
  const manages = roster.value?.canManage === true
  const { models, catalog } = useChoices(manages ? port : undefined, loadModels, accessSignal)
  const readChart = useCallback((signal: AbortSignal) => (roles as ResidentRolePort).getChart(signal), [roles])
  const chart = useRead(roles === undefined || !manages ? undefined : readChart, accessSignal)
  const [step, setStep] = useState(() => creation.pending === undefined ? 0 : STEPS.length - 1)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const preferred = models.value?.default
  const needsModel = creation.pending === undefined && creation.values.model === ''
  useEffect(() => {
    if (needsModel && preferred !== undefined && models.value?.options.some(option => option.id === preferred) === true) {
      drafts.editCreation({ values: { ...drafts.creation.getSnapshot().values, model: preferred } })
    }
  }, [drafts, needsModel, preferred, models.value])

  const locked = creation.pending !== undefined
  const vacant = vacantRoles(chart.value?.circles ?? [])
  const last = step === STEPS.length - 1
  const missing = creation.name.trim() === '' ? 'create.needsName' as const
    : creation.values.model === '' ? 'create.needsModel' as const : undefined
  const blocked = locked ? undefined : step === 0 && creation.name.trim() === '' ? missing
    : step === 1 && creation.values.model === '' ? missing : undefined
  const submit = async (): Promise<void> => {
    const created = await drafts.submit(port)
    if (created !== undefined && mounted.current) showAgent(created)
  }
  let body: ReactNode
  if (roster.value === undefined) {
    body = roster.failure === undefined
      ? <p className={css.status} role="status">{t('profile.loading')}</p>
      : <div className={css.status}>
        <Failure t={t} message={roster.failure} />
        <Button size="sm" variant="outline" onClick={roster.reload}>{t('profile.retry')}</Button>
      </div>
  } else if (!manages) {
    body = <p className={css.status} role="status">{t('create.ownerOnly')}</p>
  } else {
    body = <>
      <ol className={css.steps} aria-label={t('create.steps', { step: step + 1, total: STEPS.length })}>
        {STEPS.map((name, index) => <li key={name} className={css.step}
          aria-current={index === step ? 'step' : undefined} data-done={index < step || undefined}>
          <span className={css.number} aria-hidden="true">{index + 1}</span>
          <span>{t(`create.step.${name}`)}</span>
        </li>)}
      </ol>
      {locked && !creation.busy && <p className={css.warning} role="status">{t('create.pending')}</p>}
      {step === 0 && <div className={css.fields}>
        <label className={css.field}>
          <span>{t('create.name')}</span>
          <Input value={creation.name} maxLength={MAX_NAME_LENGTH} required disabled={locked} data-modal-autofocus
            onChange={(event) => { drafts.editCreation({ name: event.target.value }) }} />
        </label>
        <label className={css.field}>
          <span>{t('create.role')}</span>
          <select className={css.input} value={creation.roleId} disabled={locked}
            onChange={(event) => { drafts.editCreation({ roleId: event.target.value }) }}>
            <option value="">{t('create.noRole')}</option>
            {creation.roleId !== '' && !vacant.some(role => role.id === creation.roleId)
              && <option value={creation.roleId}>{t('create.selectedRole')}</option>}
            {vacant.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}
          </select>
        </label>
        {chart.failure !== undefined && <div className={css.failureRow}>
          <p className={css.failure} role="alert">{t('roles.loadFailed')}</p>
          <Button size="sm" variant="outline" onClick={chart.reload}>{t('profile.retry')}</Button>
        </div>}
      </div>}
      {step === 1 && <ModelPromptFields heading={false} value={creation.values} disabled={locked} models={models}
        agentName={creation.name} openModelSettings={openModelSettings} t={t}
        onChange={(values) => { drafts.editCreation({ values }) }} />}
      {step === 2 && <PluginPermissionFields heading={false} value={creation.values} held={{}} disabled={locked}
        catalog={catalog} resolveText={resolveText} t={t} onChange={(values) => { drafts.editCreation({ values }) }} />}
      {creation.failure !== undefined && <Failure t={t} message={creation.failure} />}
      {blocked !== undefined && <p className={css.hint}>{t(blocked)}</p>}
    </>
  }
  const footer = roster.value === undefined || !manages ? undefined : <>
    {creation.storedResidentId !== undefined && <Button variant="outline" disabled={creation.busy} onClick={() => {
      showAgent(creation.storedResidentId as string)
    }}>{t('create.openStored')}</Button>}
    {locked && <Button variant="outline" disabled={creation.busy} onClick={() => { drafts.startOver() }}>
      {t('create.startOver')}
    </Button>}
    {step > 0 && <Button variant="ghost" disabled={creation.busy} onClick={() => { setStep(step - 1) }}>{t('create.back')}</Button>}
    {last
      ? <Button variant="primary" disabled={creation.busy || missing !== undefined} onClick={() => { void submit() }}>
        {t(creation.busy ? 'create.creating' : locked ? 'create.retry' : 'create.submit')}
      </Button>
      : <Button variant="primary" disabled={blocked !== undefined} onClick={() => { setStep(step + 1) }}>{t('create.next')}</Button>}
  </>
  return (
    <Modal open onClose={onClose} title={t('create.title')} closeLabel={t('create.close')} footer={footer}
      contentClassName={css.content ?? ''}>
      {body}
    </Modal>
  )
}
