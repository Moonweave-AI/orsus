/** Editor and read-only view of an agent's three configuration parts: model, system prompt, plugin permissions. */

import { useId, type ReactNode } from 'react'
import { Button, Checkbox, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import type { AgentPluginPermission, PluginCatalog } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { ModelChoices } from '../client/port.ts'
import type { ProfileTranslate } from '../profile/model.ts'
import { modelName, pluginName, type ResolveText } from './names.ts'
import { PermissionDial } from './PermissionDial.tsx'
import {
  activePreset, applyPreset, initialPermission, MAX_PROMPT_LENGTH, PERMISSION_PRESETS, permissionChoices, withPermission,
  type AgentValues, type PermissionPreset, type PluginPermissions,
} from './values.ts'
import css from '../profile/ResidentProfile.module.css'

/** A Host list the editor chooses from; both fields are absent while it loads. */
export interface EditorChoices<T> {
  readonly value?: T | undefined
  /** The latest read failed. */
  readonly failed?: boolean
  readonly retry: () => void
}

/** Inputs of the agent configuration editor. */
export interface AgentConfigEditorProps {
  /** The configuration being edited. */
  readonly value: AgentValues
  /** Permissions stored on the agent, which may be kept or lowered even when the Host no longer offers them. */
  readonly held: PluginPermissions
  readonly onChange: (next: AgentValues) => void
  readonly disabled?: boolean
  readonly models: EditorChoices<ModelChoices>
  readonly catalog: EditorChoices<PluginCatalog>
  /** Agent name used by the local prompt template. */
  readonly agentName: string
  /** Resolve plugin display titles in the current language. */
  readonly resolveText: ResolveText
  /** Show the model provider settings; absent when the frame has no settings pages. */
  readonly openModelSettings?: (() => void) | undefined
  readonly t: ProfileTranslate
}

/** One plugin row: either grantable, held from earlier, or unavailable with a reason. */
interface PluginRow {
  readonly id: string
  readonly label: string
  readonly plugin?: PluginCatalog['plugins'][number] | undefined
  readonly reason?: PluginCatalog['unavailable'][number]['reason'] | undefined
}

function pluginRows(
  catalog: PluginCatalog | undefined, selected: PluginPermissions, held: PluginPermissions, resolveText: ResolveText,
): PluginRow[] {
  const label = (id: string): string => pluginName(id, catalog, resolveText)
  const offered = new Map(catalog?.plugins.map(plugin => [plugin.id, plugin]))
  const refused = new Map(catalog?.unavailable.map(entry => [entry.id, entry.reason]))
  const stored = [...new Set([...Object.keys(held), ...Object.keys(selected)])].filter(id => !offered.has(id)).sort()
  return [
    ...[...offered.values()].map(plugin => ({ id: plugin.id, label: label(plugin.id), plugin })),
    ...stored.map(id => ({ id, label: label(id), reason: refused.get(id) })),
    ...[...refused].filter(([id]) => !stored.includes(id)).map(([id, reason]) => ({ id, label: label(id), reason })),
  ]
}

/** Inputs of the model and system prompt fields. */
export interface ModelPromptFieldsProps extends Pick<AgentConfigEditorProps,
  'value' | 'onChange' | 'disabled' | 'models' | 'agentName' | 'openModelSettings' | 't'> {
  /** Show the section heading; the creation dialog names the step instead. */
  readonly heading?: boolean
}

/**
 * Edit the model and the system prompt.
 * @param props - current values, model choices, and the change handler.
 * @returns the two fields.
 */
export function ModelPromptFields({
  value, onChange, disabled = false, models, agentName, openModelSettings, t, heading = true,
}: ModelPromptFieldsProps): ReactNode {
  const id = useId()
  const options = models.value?.options ?? []
  const listed = options.some(option => option.id === value.model)
  return (
    <section className={css.section} aria-labelledby={heading ? `${id}-model` : undefined}>
      {heading && <h3 id={`${id}-model`} className={css.heading}>{t('config.modelAndPrompt')}</h3>}
      <label className={css.field}>
        <span>{t('config.model')}</span>
        <select className={css.input} value={value.model} disabled={disabled}
          onChange={(event) => { onChange({ ...value, model: event.target.value }) }}>
          {value.model === '' && <option value="">{t('config.chooseModel')}</option>}
          {value.model !== '' && !listed && <option value={value.model}>
            {models.value === undefined ? value.model : t('config.modelUnlisted', { model: value.model })}
          </option>}
          {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
      <ChoicesStatus choices={models} loading={t('config.modelsLoading')} failure={t('config.modelsFailed')} t={t} />
      {models.value !== undefined && options.length === 0 && <div className={css.notice} role="status">
        <p>{t('config.noModels')}</p>
        <div className={css.actions}>
          {openModelSettings !== undefined && <Button size="sm" variant="primary" onClick={openModelSettings}>
            {t('config.openModelSettings')}
          </Button>}
          <Button size="sm" variant="outline" onClick={models.retry}>{t('config.reloadModels')}</Button>
        </div>
      </div>}
      <label className={css.field}>
        <span>{t('config.prompt')}</span>
        <textarea className={css.prompt} rows={8} maxLength={MAX_PROMPT_LENGTH} value={value.systemPrompt} disabled={disabled}
          placeholder={t('config.promptHint')} onChange={(event) => { onChange({ ...value, systemPrompt: event.target.value }) }} />
      </label>
      <div className={css.fieldFoot}>
        <span className={css.secondary}>{t('config.characters', { count: value.systemPrompt.length })}</span>
        {value.systemPrompt.trim() === '' && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => {
          onChange({ ...value, systemPrompt: t('config.promptTemplate', { name: agentName.trim() || t('config.unnamed') }) })
        }}>{t('config.usePromptTemplate')}</Button>}
      </div>
    </section>
  )
}

/** Inputs of the plugin permission fields. */
export interface PluginPermissionFieldsProps extends Pick<AgentConfigEditorProps,
  'value' | 'held' | 'onChange' | 'disabled' | 'catalog' | 'resolveText' | 't'> {
  /** Show the section heading; the creation dialog names the step instead. */
  readonly heading?: boolean
}

const PRESETS = Object.keys(PERMISSION_PRESETS) as PermissionPreset[]

/**
 * Edit plugin permissions with one autonomy dial per plugin and three presets.
 * @param props - current values, stored permissions, plugin catalog, and the change handler.
 * @returns the plugin list.
 */
export function PluginPermissionFields({
  value, held, onChange, disabled = false, catalog, resolveText, t, heading = true,
}: PluginPermissionFieldsProps): ReactNode {
  const id = useId()
  const rows = pluginRows(catalog.value, value.pluginPermissions, held, resolveText)
  const select = (plugin: string, level: AgentPluginPermission | undefined): void => {
    onChange({ ...value, pluginPermissions: withPermission(value.pluginPermissions, plugin, level) })
  }
  const choicesOf = (plugin: string): readonly AgentPluginPermission[] => permissionChoices(
    rows.find(row => row.id === plugin)?.plugin, Object.hasOwn(held, plugin) ? held[plugin] : undefined,
  )
  const selectedCount = Object.keys(value.pluginPermissions).length
  const current = activePreset(value.pluginPermissions)
  return (
    <section className={css.section} aria-labelledby={heading ? `${id}-plugins` : undefined}>
      {heading && <h3 id={`${id}-plugins`} className={css.heading}>
        {t('plugins.title')} <span className={css.secondary}>{t('plugins.selected', { count: selectedCount })}</span>
      </h3>}
      <p className={css.secondary}>{t('plugins.description')}</p>
      <ChoicesStatus choices={catalog} loading={t('plugins.loading')} failure={t('plugins.failed')} t={t} />
      {catalog.value !== undefined && rows.length === 0 && <p className={css.empty}>{t('plugins.none')}</p>}
      {rows.length > 0 && <div className={css.presets} role="group" aria-label={t('plugins.preset.label')}>
        {PRESETS.map(preset => (
          <button key={preset} type="button" className={css.preset} aria-pressed={current === preset}
            disabled={disabled || selectedCount === 0}
            onClick={() => { onChange({ ...value, pluginPermissions: applyPreset(value.pluginPermissions, preset, choicesOf) }) }}>
            {t(`plugins.preset.${preset}`)}
          </button>
        ))}
      </div>}
      <ul className={css.plugins}>
        {rows.map((row) => {
          const selected = Object.hasOwn(value.pluginPermissions, row.id) ? value.pluginPermissions[row.id] : undefined
          const stored = Object.hasOwn(held, row.id) ? held[row.id] : undefined
          const choices = permissionChoices(row.plugin, stored)
          const start = initialPermission(choices, stored)
          return (
            <li key={row.id} className={css.plugin}>
              <div className={css.pluginHead}>
                <Checkbox className={css.pluginName} label={row.label} checked={selected !== undefined}
                  disabled={disabled || (selected === undefined && start === undefined)}
                  onChange={(checked) => { select(row.id, checked ? start : undefined) }} />
                {row.plugin !== undefined && <Tag tone="quiet">{t(`plugins.kind.${row.plugin.kind}`)}</Tag>}
                {selected !== undefined && <PermissionDial label={t('plugins.permissionFor', { plugin: row.label })}
                  value={selected} choices={choices} disabled={disabled} t={t} onChange={(level) => { select(row.id, level) }} />}
              </div>
              {row.plugin !== undefined && <p className={css.secondary}>
                {[
                  row.plugin.readTools.length > 0 ? t('plugins.reads', { tools: row.plugin.readTools.join(', ') }) : undefined,
                  row.plugin.writeTools.length > 0 ? t('plugins.writes', { tools: row.plugin.writeTools.join(', ') }) : undefined,
                ].filter(Boolean).join(' · ')}
              </p>}
              {row.plugin === undefined && catalog.value !== undefined && <p className={css.warning}>
                {t(row.reason === undefined ? 'plugins.notOffered' : `plugins.reason.${row.reason}`)}
                {stored === undefined ? '' : ` ${t('plugins.heldNote')}`}
              </p>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * Edit model, system prompt, and plugin permissions.
 * @param props - current values, stored permissions, Host choices, and the change handler.
 * @returns the three configuration fields.
 */
export function AgentConfigEditor(props: AgentConfigEditorProps): ReactNode {
  return (
    <div className={css.editor}>
      <ModelPromptFields {...props} />
      <PluginPermissionFields {...props} />
    </div>
  )
}

function ChoicesStatus({ choices, loading, failure, t }: {
  readonly choices: EditorChoices<unknown>
  readonly loading: string
  readonly failure: string
  readonly t: ProfileTranslate
}): ReactNode {
  if (choices.failed === true) return <div className={css.failureRow} role="alert">
    <p className={css.failure}>{failure}</p>
    <Button size="sm" variant="outline" onClick={choices.retry}>{t('profile.retry')}</Button>
  </div>
  return choices.value === undefined ? <p className={css.secondary} role="status">{loading}</p> : null
}

/**
 * Show a configuration to a viewer who cannot change it.
 * @param props - stored configuration, the Host lists that name its ids, and translator.
 * @returns the three configuration parts as text.
 */
export function AgentConfigSummary({ value, models, catalog, resolveText, t, editable = false }: {
  readonly value: AgentValues
  readonly models: ModelChoices | undefined
  readonly catalog: PluginCatalog | undefined
  readonly resolveText: ResolveText
  readonly t: ProfileTranslate
  /** The viewer may change the configuration, so the read-only notice is omitted. */
  readonly editable?: boolean
}): ReactNode {
  const entries = Object.entries(value.pluginPermissions).sort(([left], [right]) => left.localeCompare(right))
  return (
    <section className={css.section}>
      {!editable && <p className={css.secondary}>{t('config.readOnly')}</p>}
      <dl className={css.fields}>
        <dt>{t('config.model')}</dt><dd>{modelName(value.model, models)}</dd>
        <dt>{t('config.prompt')}</dt><dd className={css.promptText}>{value.systemPrompt || t('config.emptyPrompt')}</dd>
        <dt>{t('plugins.title')}</dt>
        <dd>{entries.length === 0 ? t('plugins.nothingSelected') : <ul className={css.list}>
          {entries.map(([plugin, level]) => <li key={plugin}>
            {pluginName(plugin, catalog, resolveText)} · {t(`permission.${level}`)}
          </li>)}
        </ul>}</dd>
      </dl>
    </section>
  )
}
