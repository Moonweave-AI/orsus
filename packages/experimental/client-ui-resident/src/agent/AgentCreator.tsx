/** Create an agent directly: name, optional vacant role, and its configuration. */

import { useCallback, useEffect, useRef, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { ModelChoices, ResidentProfilePort, ResidentRolePort } from '../client/port.ts'
import type { ProfileTranslate } from '../profile/model.ts'
import { Failure } from '../profile/Failure.tsx'
import { AgentConfigEditor } from './AgentConfigEditor.tsx'
import type { AgentDrafts } from './drafts.ts'
import type { ResolveText } from './names.ts'
import { MAX_NAME_LENGTH } from './values.ts'
import { useChoices } from './use-choices.ts'
import { useRead } from './use-read.ts'
import { vacantRoles } from './roles.ts'
import css from '../profile/ResidentProfile.module.css'

/** Services of the creation form. */
export interface AgentCreatorProps {
  readonly port: ResidentProfilePort
  /** Organization chart calls; without them no role can be chosen here. */
  readonly roles?: ResidentRolePort | undefined
  readonly drafts: AgentDrafts
  readonly loadModels: () => Promise<ModelChoices>
  readonly resolveText: ResolveText
  /** Show the model provider settings; the draft is kept while the form is closed. */
  readonly openModelSettings?: (() => void) | undefined
  readonly accessSignal?: AbortSignal | undefined
  /** Show an agent: the new one, or the stored agent of an unfinished creation. */
  readonly showAgent: (residentId: string) => void
  readonly t: ProfileTranslate
}

/**
 * Render the creation form. Its fields and request id live in the draft owner, so closing the form and opening it
 * again resumes the same creation.
 * @param props - Remote ports, draft owner, and navigation.
 * @returns the form, or a read-only notice for a viewer who cannot manage agents.
 */
export function AgentCreator({
  port, roles, drafts, loadModels, resolveText, openModelSettings, accessSignal, showAgent, t,
}: AgentCreatorProps): ReactNode {
  const subscribe = useCallback((listener: () => void) => drafts.creation.subscribe(listener), [drafts])
  const creation = useSyncExternalStore(subscribe, () => drafts.creation.getSnapshot())
  const readRoster = useCallback((signal: AbortSignal) => port.listRoster(signal), [port])
  const roster = useRead(readRoster, accessSignal)
  const manages = roster.value?.canManage === true
  const { models, catalog } = useChoices(manages ? port : undefined, loadModels, accessSignal)
  const readChart = useCallback((signal: AbortSignal) => (roles as ResidentRolePort).getChart(signal), [roles])
  const chart = useRead(roles === undefined || !manages ? undefined : readChart, accessSignal)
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

  if (roster.value === undefined) return roster.failure === undefined
    ? <p className={css.status} role="status">{t('profile.loading')}</p>
    : <div className={css.status}>
      <Failure t={t} message={roster.failure} />
      <Button size="sm" variant="outline" onClick={roster.reload}>{t('profile.retry')}</Button>
    </div>
  if (!manages) return <p className={css.status} role="status">{t('create.ownerOnly')}</p>

  const locked = creation.pending !== undefined
  const vacant = vacantRoles(chart.value?.circles ?? [])
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const created = await drafts.submit(port)
    if (created !== undefined && mounted.current) showAgent(created)
  }
  const missing = locked
    ? undefined
    : creation.name.trim() === ''
      ? creation.values.model === '' ? 'create.needsNameAndModel' as const : 'create.needsName' as const
      : creation.values.model === '' ? 'create.needsModel' as const : undefined
  return (
    <form className={css.creator} aria-label={t('create.title')} onSubmit={(event) => { void submit(event) }}>
      <h2 className={css.title}>{t('create.title')}</h2>
      <label className={css.field}>
        <span>{t('create.name')}</span>
        <input className={css.input} value={creation.name} maxLength={MAX_NAME_LENGTH} required disabled={locked}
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
      <AgentConfigEditor value={creation.values} held={{}} disabled={locked} models={models} catalog={catalog}
        agentName={creation.name} resolveText={resolveText} openModelSettings={openModelSettings} t={t}
        onChange={(values) => { drafts.editCreation({ values }) }} />
      <div className={css.footer}>
        {creation.failure !== undefined && <Failure t={t} message={creation.failure} />}
        {locked && !creation.busy && <p className={css.warning} role="status">{t('create.pending')}</p>}
        {missing !== undefined && <p className={css.secondary}>{t(missing)}</p>}
        <div className={css.actions}>
          {creation.storedResidentId !== undefined && <Button variant="outline" disabled={creation.busy} onClick={() => {
            showAgent(creation.storedResidentId as string)
          }}>{t('create.openStored')}</Button>}
          {locked && <Button variant="outline" disabled={creation.busy} onClick={() => { drafts.startOver() }}>
            {t('create.startOver')}
          </Button>}
          <Button variant="ghost" disabled={creation.busy} onClick={() => { drafts.resetCreation() }}>{t('create.clear')}</Button>
          <Button type="submit" variant="primary" disabled={creation.busy || missing !== undefined}>
            {t(creation.busy ? 'create.creating' : locked ? 'create.retry' : 'create.submit')}
          </Button>
        </div>
      </div>
    </form>
  )
}
