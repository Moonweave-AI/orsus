/** Plugin configuration section: a form generated from the entry's `Config` schema, with the layer each value comes from. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, Input, kit, Select, Skeleton, Tag } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { PluginConfigView } from '@moonweaveai/orsus-api-remotes/client'
import { fill } from './connectors-draft.ts'
import { configFields, fieldTitle, parseField, valueText, type ConfigField } from './config-form.ts'
import type { ConfigPageFace as FullFace } from './config-store.ts'
import css from './ConnectorsSection.module.css'

const { Switch } = kit

/** Props of the configuration section. */
export type PluginConfigSectionProps = PropsRuntime<'plugins.detail.section'> & PropsLocale<'pluginConnectors'> & InjectFace<FullFace>

type Translate = PluginConfigSectionProps['t']

/** The injected actions, without the reactive source the renderer binds as a hook. */
type ConfigPageFace = Omit<FullFace, 'hooks'>

/** One field's control, its layer note, and its issue. */
function FieldRow({ field, view, draft, reset, onEdit, onReset, t }: {
  readonly field: ConfigField
  readonly view: PluginConfigView
  readonly draft: string | undefined
  readonly reset: boolean
  readonly onEdit: (text: string) => void
  readonly onReset: () => void
  readonly t: Translate
}): ReactNode {
  const overridden = view.overriddenByHigherLayer.includes(field.key)
  const secret = view.secrets.find(entry => entry.path.length === 1 && entry.path[0] === field.key)
  const shown = draft ?? valueText(field, view.effective[field.key])
  const parsed = draft === undefined ? undefined : parseField(field, draft)
  const label = fieldTitle(field.key)
  const wide = field.kind === 'lines' || field.kind === 'json'
  const locked = overridden
  let control: ReactNode
  if (field.secret || secret !== undefined) {
    control = (
      <Input aria-label={label} type="password" autoComplete="off" disabled={locked} value={draft ?? ''}
        placeholder={t('configSecretPlaceholder')} onChange={(event) => { onEdit(event.target.value) }} />
    )
  } else if (field.kind === 'boolean') {
    control = (
      <Switch label={label} disabled={locked} checked={shown === 'true'} onChange={(on) => { onEdit(String(on)) }} />
    )
  } else if (field.kind === 'choice') {
    control = (
      <Select ariaLabel={label} placeholder={label} disabled={locked} value={shown} onChange={onEdit}
        options={field.options.map(option => ({ id: String(option), label: String(option) }))} />
    )
  } else if (field.kind === 'lines' || field.kind === 'json') {
    control = (
      <textarea className={css.textarea} aria-label={label} disabled={locked} rows={field.kind === 'json' ? 4 : 3} spellCheck={false}
        value={shown} onChange={(event) => { onEdit(event.target.value) }} />
    )
  } else {
    control = (
      <Input aria-label={label} disabled={locked} value={shown} placeholder={t('configInherited')} spellCheck={false} inputMode={field.kind === 'number' ? 'decimal' : undefined}
        onChange={(event) => { onEdit(event.target.value) }} />
    )
  }
  const inOverride = Object.hasOwn(view.override, field.key)
  return (
    <div className={css.configRow} data-config-key={field.key} data-wide={wide || undefined}>
      <div className={css.configText}>
        <span className={css.configKey} title={field.key}>{label}</span>
        {field.description === undefined ? null : <span className={css.meta}>{field.description}</span>}
        {secret === undefined && !field.secret ? null : (
          <span className={css.meta}>{`${t('configSecret')} · ${secret?.set === true ? t('configSecretSet') : t('configSecretUnset')}`}</span>
        )}
        {overridden ? <p className={css.warning} role="note">{t('configOverridden')}</p> : null}
        {parsed?.ok === false ? <span className={css.error} role="alert">{t(parsed.issue === 'number' ? 'configNumberInvalid' : 'configJsonInvalid')}</span> : null}
      </div>
      <div className={css.configControl}>
        {control}
        {inOverride && !overridden && !reset ? <Button variant="ghost" size="sm" onClick={onReset}>{t('configReset')}</Button> : null}
      </div>
    </div>
  )
}

/** The form of one loaded entry. */
function ConfigForm({ view, state, face, t }: {
  readonly view: PluginConfigView
  readonly state: { readonly saving: boolean; readonly saved: boolean; readonly saveError?: string | undefined }
  readonly face: ConfigPageFace
  readonly t: Translate
}): ReactNode {
  const fields = useMemo(() => configFields(view.schema, view.effective), [view.schema, view.effective])
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({})
  const [resets, setResets] = useState<ReadonlySet<string>>(new Set())
  const parsedDrafts = fields.flatMap((field) => {
    const draft = drafts[field.key]
    return draft === undefined ? [] : [[field, parseField(field, draft)] as const]
  })
  const set: Record<string, JsonValue> = {}
  let invalid = false
  for (const [field, parsed] of parsedDrafts) {
    if (parsed.ok) set[field.key] = parsed.value
    else invalid = true
  }
  const changed = parsedDrafts.length > 0 || resets.size > 0
  const save = (): void => {
    void face.save(view.id, set, [...resets]).then((saved) => {
      if (saved) { setDrafts({}); setResets(new Set()) }
    })
  }
  if (fields.length === 0) return <p className={css.meta}>{t('configNoFields')}</p>
  return (
    <div className={css.configFields}>
      {fields.map(field => (
        <FieldRow key={field.key} field={field} view={view} draft={drafts[field.key]} reset={resets.has(field.key)} t={t}
          onEdit={(text) => {
            setDrafts(current => ({ ...current, [field.key]: text }))
            setResets((current) => { const next = new Set(current); next.delete(field.key); return next })
          }}
          onReset={() => {
            setResets(current => new Set(current).add(field.key))
            setDrafts((current) => { const { [field.key]: _dropped, ...rest } = current; return rest })
          }} />
      ))}
      <div className={css.actions}>
        <Button variant="primary" size="sm" disabled={state.saving || invalid || !changed} onClick={save}>
          {state.saving ? t('configSaving') : t('configSave')}
        </Button>
        {state.saved && !changed ? <Tag tone="success">{t('configSaved')}</Tag> : null}
      </div>
      {state.saveError === undefined ? null : <p className={css.error} role="alert">{fill(t('configSaveFailed'), { error: state.saveError })}</p>}
    </div>
  )
}

/**
 * Render the configuration section of a row's page.
 * @param props - the detail owner props, locale, and injected state and actions.
 * @returns the form, or nothing for a subject that is not an editable profile entry.
 */
export function PluginConfigSection(props: PluginConfigSectionProps): ReactNode {
  const { subject, t } = props
  const id = subject.kind === 'row' ? subject.row.rowId : undefined
  const state = props.useConfig(snapshot => id === undefined ? undefined : snapshot.entries[id])
  useEffect(() => { if (id !== undefined) props.ensure(id) }, [id, props.ensure])
  if (id === undefined || state === undefined || state.status === 'missing') return null
  let body: ReactNode
  if (state.status === 'loading' && state.view === undefined) {
    body = (
      <div className={css.loading} role="status">
        <span className={css.srOnly}>{t('configLoading')}</span>
        {[0, 1].map(row => <Skeleton key={row} height={32} width="100%" />)}
      </div>
    )
  } else if (state.view === undefined) {
    body = <p className={css.error} role="alert">{fill(t('configFailed'), { error: state.error ?? '' })}</p>
  } else body = <ConfigForm key={state.view.id} view={state.view} state={state} face={props} t={t} />
  return (
    <section className={css.section} data-plugin-config={id}>
      <h3 className={css.strong}>{t('configTitle')}</h3>
      {body}
    </section>
  )
}
