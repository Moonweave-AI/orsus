/** Environment section of the Agents settings: per-agent binding mode and a details dialog for the request. */
import { useState, type ReactNode } from 'react'
import { Dialog, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeKey, CustomizeT } from './locales.ts'
import type { AutonomyRow, SettingsModel } from './settings-controller.ts'
import type { EnvironmentMode, EnvironmentPosture, EnvironmentSection } from './types.ts'
import css from './Settings.module.css'

const { Badge, Field, Input, PersonAvatar, Segmented, SelectMenu, SettingCard, SettingItem, SettingSection } = kit

const MODE_KEYS: Readonly<Record<EnvironmentMode | 'none', CustomizeKey>> = {
  none: 'environmentModeNone',
  own: 'environmentModeOwn',
  project: 'environmentModeProject',
  host: 'environmentModeHost',
  ephemeral: 'environmentModeEphemeral',
}
const MODES = ['none', 'own', 'project', 'host', 'ephemeral'] as const
const POSTURES: readonly EnvironmentPosture[] = ['balanced', 'strict', 'disabled']
const POSTURE_KEYS: Readonly<Record<EnvironmentPosture, CustomizeKey>> = {
  balanced: 'environmentPostureBalanced',
  strict: 'environmentPostureStrict',
  disabled: 'environmentPostureDisabled',
}

/** Props of {@link EnvironmentSettingsSection}. */
export interface EnvironmentSettingsProps {
  readonly t: CustomizeT
  readonly model: SettingsModel
  /** Request an amendment; `null` returns the agent to the Host world. */
  readonly onChange: (agent: string, environment: EnvironmentSection | null) => void
}

function numberOrUndefined(text: string): number | undefined {
  const value = Number(text)
  return text.trim() === '' || !Number.isFinite(value) ? undefined : value
}

/**
 * Build the section a details form describes.
 * @param mode - selected mode.
 * @param form - raw form fields; blank fields are omitted so `resolve()` fills them.
 * @returns the section to amend.
 */
export function sectionFromForm(mode: EnvironmentMode, form: Readonly<Record<'provider' | 'image' | 'cpus' | 'memoryMiB' | 'gpus' | 'idle' | 'destroy', string>> & { readonly posture: EnvironmentPosture | '' }): EnvironmentSection {
  const cpus = numberOrUndefined(form.cpus)
  const memoryMiB = numberOrUndefined(form.memoryMiB)
  const gpus = numberOrUndefined(form.gpus)
  const idleSuspendMinutes = numberOrUndefined(form.idle)
  const destroyAfterDays = numberOrUndefined(form.destroy)
  const resources = {
    ...(cpus === undefined ? {} : { cpus }),
    ...(memoryMiB === undefined ? {} : { memoryMiB }),
    ...(gpus === undefined ? {} : { gpus }),
  }
  const request = {
    ...(form.provider.trim() === '' ? {} : { provider: form.provider.trim() }),
    ...(form.image.trim() === '' ? {} : { image: form.image.trim() }),
    ...(Object.keys(resources).length === 0 ? {} : { resources }),
    ...(form.posture === '' ? {} : { network: { posture: form.posture } }),
    ...(idleSuspendMinutes === undefined ? {} : { idleSuspendMinutes }),
    ...(destroyAfterDays === undefined ? {} : { destroyAfterDays }),
  }
  return Object.keys(request).length === 0 ? { mode } : { mode, request }
}

function text(value: number | string | undefined): string {
  return value === undefined ? '' : String(value)
}

function DetailsDialog({ t, agent, onClose, onSave }: {
  readonly t: CustomizeT
  readonly agent: AutonomyRow & { readonly environment: EnvironmentSection }
  readonly onClose: () => void
  readonly onSave: (section: EnvironmentSection) => void
}): ReactNode {
  const request = agent.environment.request
  const [mode, setMode] = useState<EnvironmentMode>(agent.environment.mode)
  const [provider, setProvider] = useState(text(request?.provider))
  const [image, setImage] = useState(text(request?.image))
  const [cpus, setCpus] = useState(text(request?.resources?.cpus))
  const [memoryMiB, setMemoryMiB] = useState(text(request?.resources?.memoryMiB))
  const [gpus, setGpus] = useState(text(request?.resources?.gpus))
  const [posture, setPosture] = useState<EnvironmentPosture | ''>(request?.network?.posture ?? '')
  const [idle, setIdle] = useState(text(request?.idleSuspendMinutes))
  const [destroy, setDestroy] = useState(text(request?.destroyAfterDays))
  const save = (): void => { onSave(sectionFromForm(mode, { provider, image, cpus, memoryMiB, gpus, idle, destroy, posture })) }
  return (
    <Dialog title={t('environmentDetailsTitle', { name: agent.name })} size="md" closeLabel={t('close')} onClose={onClose} onSubmit={save}
      footer={<><Button variant="ghost" onClick={onClose}>{t('cancel')}</Button><Button variant="primary" onClick={save}>{t('environmentRequestChange')}</Button></>}>
      <div className={css.form}>
        <p className={css.muted}>{t('environmentApprovalHint')}</p>
        <Field label={t('environmentMode')}>
          <SelectMenu ariaLabel={t('environmentMode')} value={mode} options={MODES.filter(item => item !== 'none').map(item => ({ id: item, label: t(MODE_KEYS[item]) }))} onChange={(value) => { setMode(value) }} />
        </Field>
        <Field label={t('environmentProvider')} hint={t('environmentProviderHint')}><Input value={provider} onChange={(event) => { setProvider(event.target.value) }} /></Field>
        <Field label={t('environmentImage')} hint={t('environmentImageHint')}><Input value={image} onChange={(event) => { setImage(event.target.value) }} /></Field>
        <Field label={t('environmentCpus')}><Input inputMode="decimal" value={cpus} onChange={(event) => { setCpus(event.target.value) }} /></Field>
        <Field label={t('environmentMemory')}><Input inputMode="numeric" value={memoryMiB} onChange={(event) => { setMemoryMiB(event.target.value) }} /></Field>
        <Field label={t('environmentGpus')}><Input inputMode="numeric" value={gpus} onChange={(event) => { setGpus(event.target.value) }} /></Field>
        <Field label={t('environmentNetwork')}>
          <Segmented variant="light" aria-label={t('environmentNetwork')} value={posture === '' ? 'balanced' : posture} onChange={setPosture}
            items={POSTURES.map(item => ({ id: item, label: t(POSTURE_KEYS[item]) }))} />
        </Field>
        <Field label={t('environmentIdleSuspend')}><Input inputMode="numeric" value={idle} onChange={(event) => { setIdle(event.target.value) }} /></Field>
        <Field label={t('environmentDestroyAfter')}><Input inputMode="numeric" value={destroy} onChange={(event) => { setDestroy(event.target.value) }} /></Field>
      </div>
    </Dialog>
  )
}

/**
 * Per-agent environment binding: a mode menu per row and a details dialog for the request.
 * Every change is requested as a charter amendment; the Host applies it after a human approval.
 * @param props - copy, the model, and the amendment callback.
 * @returns the section.
 */
export function EnvironmentSettingsSection({ t, model, onChange }: EnvironmentSettingsProps): ReactNode {
  const [detailsFor, setDetailsFor] = useState<string | null>(null)
  const readOnly = model.environmentWritable === false
  const detailed = readOnly ? undefined : model.agents.find(agent => agent.id === detailsFor)
  if (model.agents.length === 0) return null
  return (
    <>
      <SettingSection title={t('environmentTitle')} description={t('environmentDescription')}>
        {readOnly && <p className={css.note} role="status">{t('environmentReadOnlyHint')}</p>}
        <SettingCard>
          {model.agents.map(agent => (
            <SettingItem
              key={agent.id}
              label={(
                <span className={css.leadLabel}>
                  <PersonAvatar id={agent.id} kind="agent" name={agent.name} avatar={agent.avatar} size={24} />
                  <span>{agent.name}</span>
                </span>
              )}
              control={readOnly
                ? <Badge v="outline">{t(MODE_KEYS[agent.environment?.mode ?? 'none'])}</Badge>
                : (
                  <>
                    {agent.environment !== undefined && <Button size="xs" variant="ghost" onClick={() => { setDetailsFor(agent.id) }}>{t('environmentDetails')}</Button>}
                    <SelectMenu
                      ariaLabel={t('environmentFor', { name: agent.name })}
                      value={agent.environment?.mode ?? 'none'}
                      options={MODES.map(item => ({ id: item, label: t(MODE_KEYS[item]) }))}
                      onChange={(value) => { onChange(agent.id, value === 'none' ? null : { mode: value }) }}
                    />
                  </>
                )}
            />
          ))}
        </SettingCard>
      </SettingSection>
      {detailed?.environment !== undefined && (
        <DetailsDialog t={t} agent={{ ...detailed, environment: detailed.environment }} onClose={() => { setDetailsFor(null) }}
          onSave={(section) => { setDetailsFor(null); onChange(detailed.id, section) }} />
      )}
    </>
  )
}
