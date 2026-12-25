/** Saved form. Field names and values are plain text. Submission uses the signed-in member. */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { Context } from '@moonweaveai/cordis'
import type { SpaceViewOwnerProps } from '@moonweaveai/orsus-client-ui-space/client'
import { Button, Checkbox, EmptyState, Input, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { formFields, savedFormSettings } from './model.ts'
import { FormSettingsEditor } from './FormSettingsEditor.tsx'
import type { FORM_NS, SpaceFormKey } from './locales.ts'
import css from './FormView.module.css'
import type { FormClientResult, FormEditor, FormField, FormFieldInput, FormSettings, FormSubmitRequest, FormSubmitResult, SaveFormRequest, SubmitterPolicy } from './types.ts'

/** Submit callback injected by the form registration. */
export interface FormInjected {
  /**
   * Send the current response.
   * @param request - form, attempt id, title, and plain-text fields.
   * @param signal - cancels the attempt.
   * @returns the host outcome.
   */
  readonly submit: (request: FormSubmitRequest, signal: AbortSignal) => Promise<FormClientResult>
  readonly loadEditor?: (viewId: string, signal?: AbortSignal) => Promise<FormEditor | null>
  readonly saveSettings?: (request: SaveFormRequest, signal?: AbortSignal) => Promise<FormSettings | null>
  /** Shared Space member and permission lifetime for the mounted view. */
  readonly access?: Context['uiSpaceMemberAccess']
}

/** Selected form, its properties, copy, and the submit callback. */
export type FormViewProps = Pick<SpaceViewOwnerProps, 'view' | 'properties'> & Partial<Pick<SpaceViewOwnerProps, 'onOpen'>> & PropsLocale<typeof FORM_NS> & FormInjected

/**
 * Draw one saved form and keep the entered text when saving does not finish.
 * Entered text, the attempt id, and a pending save belong to one `view.id`; selecting another form starts fresh.
 * @param props - selected view, property definitions, translator, and submit callback.
 * @returns the form, or a notice when its configuration cannot be applied.
 */
export function FormView(props: FormViewProps): ReactNode {
  return props.access === undefined
    ? <FormPanel key={props.view.id} {...props} />
    : <AuthorizedForm {...props} access={props.access} />
}

function AuthorizedForm(props: FormViewProps & { access: Context['uiSpaceMemberAccess'] }): ReactNode {
  const subscribe = useCallback((listener: () => void) => props.access.subscribe(listener), [props.access])
  const { revision, signal, pending } = useSyncExternalStore(subscribe, () => props.access.getSnapshot())
  if (signal === undefined && pending === true) return <kit.MemberPageWait />
  if (signal === undefined || signal.aborted) {
    return (
      <div role="status">
        <EmptyState compact illustration="locked" title={props.t('form.signInTitle')} body={props.t('form.signIn')} />
      </div>
    )
  }
  return <FormPanel key={JSON.stringify([props.view.id, revision])} {...props} accessSignal={signal} />
}

function FormPanel(props: FormViewProps & { accessSignal?: AbortSignal }): ReactNode {
  const [savedSettings, setSavedSettings] = useState<FormSettings | null>(null)
  const { loadEditor, saveSettings, properties, t, view, accessSignal } = props
  const settings = savedSettings ?? savedFormSettings(view.config)?.settings ?? null
  return <>
    {loadEditor === undefined || saveSettings === undefined ? null : (
      <FormSettingsEditor properties={properties} t={t} onSaved={setSavedSettings}
        load={() => loadEditor(view.id, accessSignal)}
        save={next => saveSettings({ viewId: view.id, settings: next }, accessSignal)} />
    )}
    <FormBody {...props} settings={settings} />
  </>
}

function FormBody(
  { view, properties, t, submit, onOpen, settings, accessSignal }: FormViewProps & {
    settings: FormSettings | null
    accessSignal?: AbortSignal
  },
): ReactNode {
  const prepared = settings === null ? { fields: [], unavailable: 0 } : formFields(settings, properties)
  const [title, setTitle] = useState('')
  const [values, setValues] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [requestId, setRequestId] = useState(newAttempt)
  const [attempt, setAttempt] = useState<FormSubmitRequest | null>(null)
  const [savedPage, setSavedPage] = useState<string | null>(null)
  const [status, setStatus] = useState<SpaceFormKey | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  if (settings === null) {
    return (
      <div role="status">
        <EmptyState compact illustration="missing" title={t('form.invalidTitle')} body={t('form.invalid')} />
      </div>
    )
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (pending.current || accessSignal?.aborted) return
    pending.current = true
    setBusy(true)
    setStatus(null)
    const request = attempt ?? { viewId: view.id, requestId, title, fields: payload(prepared.fields, values) }
    setAttempt(request)
    void submit(request, accessSignal ?? new AbortController().signal).then((result) => {
      if (!alive.current) return
      const next = result.ok ? outcome(result.value) : failureNotice(result)
      setStatus(next.key)
      if (result.ok) setSavedPage(result.value.pageId)
      if (next.reset === 'clear') {
        setAttempt(null)
        setTitle('')
        setValues(new Map())
        setRequestId(newAttempt())
      } else if (next.reset === 'edit') setAttempt(null)
    }, (_error: unknown) => {
      if (alive.current) setStatus('form.interrupted')
    }).finally(() => {
      pending.current = false
      if (alive.current) setBusy(false)
    })
  }

  return (
    <form className={css.form} aria-label={t('form.label')} aria-busy={busy} noValidate autoComplete="off" onSubmit={onSubmit}>
      <p className={css.note}>{t(policyKey(settings.submitter))}</p>
      {settings.submitter === 'public-link' ? <p className={css.note}>{t('form.publicLinkNote')}</p> : null}
      {prepared.unavailable > 0 ? <p className={css.note}>{t('form.unavailableFields', { count: prepared.unavailable })}</p> : null}
      <p className={css.note}>{t('form.automations', { count: settings.onSubmit.length })}</p>
      <fieldset disabled={attempt !== null || busy}>
        <label className={css.field}>
          <span className={css.name}>{t('form.title')}</span>
          <Input value={title} onChange={(event) => { setTitle(event.target.value) }} />
        </label>
        {prepared.fields.map(field => field.type === 'checkbox'
          ? (
            <Checkbox
              className={css.check}
              key={field.id}
              label={field.name}
              checked={values.get(field.id) === 'true'}
              onChange={(checked) => { setField(setValues, field.id, checked ? 'true' : 'false') }}
            />
          )
          : (
            <label className={css.field} key={field.id}>
              <span className={css.name}>{field.name}</span>
              {field.type === 'text'
                ? (
                  <textarea
                    className={css.control}
                    rows={3}
                    value={values.get(field.id) ?? ''}
                    onChange={(event) => { setField(setValues, field.id, event.target.value) }}
                  />
                )
                : (
                  <Input
                    value={values.get(field.id) ?? ''}
                    onChange={(event) => { setField(setValues, field.id, event.target.value) }}
                  />
                )}
            </label>
          ))}
      </fieldset>
      <Button className={css.submit} variant="primary" size="md" type="submit" disabled={busy || (status === 'form.outcomeUnknown' || status === 'form.conflict')}>{busy ? t('form.submitting') : t('form.submit')}</Button>
      <p className={css.status} role="status">{status === null ? '' : t(status)}</p>
      {savedPage === null || onOpen === undefined ? null
        : <Button className={css.submit} size="sm" onClick={() => { onOpen(savedPage) }}>{t('form.openResponse')}</Button>}
    </form>
  )
}

function policyKey(policy: SubmitterPolicy): SpaceFormKey {
  switch (policy) {
    case 'members': return 'form.policy.members'
    case 'guests': return 'form.policy.guests'
    case 'public-link': return 'form.policy.publicLink'
  }
}

function payload(fields: readonly FormField[], values: ReadonlyMap<string, string>): FormFieldInput[] {
  const inputs: FormFieldInput[] = []
  for (const field of fields) {
    if (field.type === 'checkbox') {
      inputs.push({ propertyId: field.id, text: values.get(field.id) === 'true' ? 'true' : 'false' })
      continue
    }
    const text = values.get(field.id) ?? ''
    if (text.trim() !== '') inputs.push({ propertyId: field.id, text })
  }
  return inputs
}

function setField(
  setValues: (update: (current: ReadonlyMap<string, string>) => ReadonlyMap<string, string>) => void,
  id: string,
  text: string,
): void {
  setValues((current) => {
    const next = new Map(current)
    next.set(id, text)
    return next
  })
}

function newAttempt(): string {
  return randomUUID()
}

interface Notice {
  readonly key: SpaceFormKey
  readonly reset: 'clear' | 'edit' | 'keep'
}

function outcome(value: FormSubmitResult): Notice {
  if (value.aborted || value.unstored.length > 0) return { key: 'form.partial', reset: 'clear' }
  switch (value.automations) {
    case 'none':
    case 'succeeded':
      return { key: 'form.saved', reset: 'clear' }
    case 'pending-approval':
      return { key: 'form.pendingApproval', reset: 'clear' }
    case 'incomplete':
      return { key: 'form.automationsIncomplete', reset: 'clear' }
    case 'unknown':
      return { key: 'form.automationsUnknown', reset: 'clear' }
  }
}

function failureNotice(result: Exclude<FormClientResult, { ok: true }>): Notice {
  if (result.code === 'form/invalid') {
    if (result.reason === 'limit') return { key: 'form.limit', reset: 'edit' }
    if (result.reason === 'config') return { key: 'form.invalid', reset: 'keep' }
    return { key: 'form.invalidRequest', reset: 'edit' }
  }
  switch (result.code) {
    case 'form/unauthenticated': return { key: 'form.signIn', reset: 'keep' }
    case 'form/forbidden': return { key: 'form.forbidden', reset: 'keep' }
    case 'form/not-found': return { key: 'form.notFound', reset: 'keep' }
    case 'form/conflict': return { key: 'form.conflict', reset: 'keep' }
    case 'form/outcome-unknown': return { key: 'form.outcomeUnknown', reset: 'keep' }
    case 'form/cancelled': return { key: 'form.cancelled', reset: 'keep' }
    case 'form/rate-limited': return { key: 'form.rateLimited', reset: 'keep' }
    case 'form/unavailable': return { key: 'form.unavailable', reset: 'keep' }
  }
}
