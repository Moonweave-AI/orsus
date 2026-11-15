/** Saved form. Field names and values are plain text. Submission uses the signed-in member. */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import type { SpaceViewOwnerProps } from '@moonweaveai/dsh-client-ui-space/client'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import { formFields, formSettings } from './model.ts'
import type { FORM_NS, SpaceFormKey } from './locales.ts'
import css from './FormView.module.css'
import type { FormClientResult, FormField, FormFieldInput, FormSubmitRequest, FormSubmitResult, SubmitterPolicy } from './types.ts'

/** Submit callback injected by the form registration. */
export interface FormInjected {
  /**
   * Send the current response.
   * @param request - form, attempt id, title, and plain-text fields.
   * @param signal - cancels the attempt.
   * @returns the host outcome.
   */
  readonly submit: (request: FormSubmitRequest, signal: AbortSignal) => Promise<FormClientResult>
}

/** Selected form, its properties, copy, and the submit callback. */
export type FormViewProps = Pick<SpaceViewOwnerProps, 'view' | 'properties'> & PropsLocale<typeof FORM_NS> & FormInjected

/**
 * Draw one saved form and keep the entered text when saving does not finish.
 * Entered text, the attempt id, and a pending save belong to one `view.id`; selecting another form starts fresh.
 * @param props - selected view, property definitions, translator, and submit callback.
 * @returns the form, or a notice when its configuration cannot be applied.
 */
export function FormView(props: FormViewProps): ReactNode {
  return <FormBody key={props.view.id} {...props} />
}

function FormBody({ view, properties, t, submit }: FormViewProps): ReactNode {
  const settings = formSettings(view.config)
  const prepared = settings === null ? { fields: [], unavailable: 0 } : formFields(settings, properties)
  const [title, setTitle] = useState('')
  const [values, setValues] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [requestId, setRequestId] = useState(newAttempt)
  const [status, setStatus] = useState<SpaceFormKey | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  if (settings === null) return <p role="status">{t('form.invalid')}</p>

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setStatus(null)
    const request = { viewId: view.id, requestId, title, fields: payload(prepared.fields, values) }
    void submit(request, new AbortController().signal).then((result) => {
      if (!alive.current) return
      const next = result.ok ? outcome(result.value) : failureNotice(result)
      setStatus(next.key)
      if (next.reset === 'clear') {
        setTitle('')
        setValues(new Map())
        setRequestId(newAttempt())
      } else if (next.reset === 'new') setRequestId(newAttempt())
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
      <label className={css.field}>
        <span className={css.name}>{t('form.title')}</span>
        <input className={css.control} value={title} onChange={(event) => { setTitle(event.target.value) }} />
      </label>
      {prepared.fields.map(field => field.type === 'checkbox'
        ? (
          <label className={css.check} key={field.id}>
            <input
              type="checkbox"
              checked={values.get(field.id) === 'true'}
              onChange={(event) => { setField(setValues, field.id, event.target.checked ? 'true' : 'false') }}
            />
            <span className={css.name}>{field.name}</span>
          </label>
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
                <input
                  className={css.control}
                  value={values.get(field.id) ?? ''}
                  onChange={(event) => { setField(setValues, field.id, event.target.value) }}
                />
              )}
          </label>
        ))}
      <button className={css.submit} type="submit" disabled={busy}>{busy ? t('form.submitting') : t('form.submit')}</button>
      <p className={css.status} role="status">{status === null ? '' : t(status)}</p>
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
  readonly reset: 'clear' | 'new' | 'keep'
}

function outcome(value: FormSubmitResult): Notice {
  if (value.aborted) return { key: 'form.cancelled', reset: 'keep' }
  if (value.unstored.length > 0) return { key: 'form.partial', reset: 'keep' }
  switch (value.automations) {
    case 'none':
    case 'ran':
      return { key: 'form.saved', reset: 'clear' }
    case 'withheld':
      return { key: 'form.withheld', reset: 'keep' }
    case 'failed':
      return { key: 'form.automationsFailed', reset: 'keep' }
  }
}

function failureNotice(result: Exclude<FormClientResult, { ok: true }>): Notice {
  if (result.code === 'form/invalid') {
    if (result.reason === 'limit') return { key: 'form.limit', reset: 'keep' }
    if (result.reason === 'config') return { key: 'form.invalid', reset: 'keep' }
    return { key: 'form.invalidRequest', reset: 'keep' }
  }
  switch (result.code) {
    case 'form/unauthenticated': return { key: 'form.signIn', reset: 'keep' }
    case 'form/forbidden': return { key: 'form.forbidden', reset: 'keep' }
    case 'form/not-found': return { key: 'form.notFound', reset: 'keep' }
    case 'form/conflict': return { key: 'form.conflict', reset: 'new' }
    case 'form/cancelled': return { key: 'form.cancelled', reset: 'keep' }
    case 'form/rate-limited': return { key: 'form.rateLimited', reset: 'keep' }
    case 'form/unavailable': return { key: 'form.unavailable', reset: 'keep' }
  }
}
