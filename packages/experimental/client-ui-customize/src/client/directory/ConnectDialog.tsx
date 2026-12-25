/**
 * The dialog that connects one account: address, sign-in values, who may use it, and one primary button. Sign-in values
 * stay in component state only while the request runs or failed, and are cleared once the Host has stored them.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, Eye, EyeOff } from 'lucide-react'
import { AppMark, Button, Dialog, IconButton, Input, SegmentedControl } from '@moonweaveai/orsus-client-ui-primitives'
import type { AppView } from '@moonweaveai/orsus-experimental-integrations'
import type { AuthValues, ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import { safeWebUrl } from '../app-views/fields.ts'
import type { CustomizeT } from '../locales.ts'
import { failureField, failureText } from './failure.ts'
import { local } from './model.ts'
import type { AppsCommands, AppsFailure } from './source.ts'
import css from './directory.module.css'

/** Time between two questions about a sign-in in the browser. */
export const SIGN_IN_POLL_MS = 2000

/** Props of {@link ConnectDialog}. */
export interface ConnectDialogProps {
  readonly t: CustomizeT
  readonly app: AppView
  readonly mark?: string | undefined
  readonly commands: AppsCommands
  /** Connection that signs in again; absent for a new account. */
  readonly existing?: ConnectionView | undefined
  readonly onClose: () => void
}

type State =
  | { readonly status: 'edit'; readonly failure?: AppsFailure | undefined }
  | { readonly status: 'working' }
  | { readonly status: 'waiting'; readonly flow: string; readonly url: string; readonly code?: string | undefined }
  | { readonly status: 'done'; readonly account: string }

/** Join the address a member typed with the token page of the app. */
function helpAddress(base: string, path: string): string | undefined {
  const trimmed = base.trim().replace(/\/+$/, '')
  return /^https?:\/\/[^/]+/i.test(trimmed) ? safeWebUrl(`${trimmed}/${path.replace(/^\/+/, '')}`) : undefined
}

/**
 * Render the connect dialog.
 * @param props - app, commands, and the connection that signs in again.
 * @returns the dialog.
 */
export function ConnectDialog({ t, app, mark, commands, existing, onClose }: ConnectDialogProps): ReactNode {
  const zh = t('locale.code') === 'zh'
  const [methodId, setMethodId] = useState(existing?.method ?? app.auth[0]?.id ?? '')
  const method = app.auth.find(item => item.id === methodId) ?? app.auth[0]
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? app.server.url ?? '')
  const [values, setValues] = useState<AuthValues>({})
  const [access, setAccess] = useState<'member' | 'space'>(existing?.access ?? 'member')
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set())
  const [state, setState] = useState<State>({ status: 'edit' })
  const flow = useRef<string | undefined>(undefined)
  const alive = useRef(true)

  // Closing while the browser sign-in waits gives that sign-in up.
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (flow.current !== undefined) void commands.signInCancel(flow.current)
    }
  }, [commands])

  const finish = (connection: ConnectionView): void => {
    flow.current = undefined
    setValues({})
    setState({ status: 'done', account: connection.account })
  }

  useEffect(() => {
    if (state.status !== 'waiting') return
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    const ask = async (): Promise<void> => {
      const answer = await commands.signInState(state.flow)
      if (stopped) return
      if (!answer.ok) { flow.current = undefined; setState({ status: 'edit', failure: answer }); return }
      if (answer.value.status === 'connected') { finish(answer.value.connection); return }
      if (answer.value.status === 'failed') {
        flow.current = undefined
        setState({ status: 'edit', failure: { ok: false, reason: answer.value.problem, message: answer.value.message } })
        return
      }
      timer = setTimeout(() => { void ask() }, SIGN_IN_POLL_MS)
    }
    timer = setTimeout(() => { void ask() }, SIGN_IN_POLL_MS)
    return () => { stopped = true; clearTimeout(timer) }
  }, [state, commands])

  const typedAddress = app.server.kind === 'typed' || app.server.kind === 'editable'
  const missing = (method?.fields ?? []).some(field => field.required !== false && (values[field.key] ?? '').trim() === '')
    || (app.server.kind === 'typed' && baseUrl.trim() === '')
  const busy = state.status === 'working' || state.status === 'waiting'

  const submit = async (): Promise<void> => {
    if (method === undefined || missing || busy) return
    setState({ status: 'working' })
    const input = {
      app: app.id,
      method: method.id,
      values,
      access,
      ...(typedAddress && baseUrl.trim() !== '' ? { baseUrl: baseUrl.trim() } : {}),
    }
    if (method.kind === 'oauth2') {
      const started = await commands.signInBegin(input)
      if (!alive.current) {
        if (started.ok) void commands.signInCancel(started.value.flow)
        return
      }
      if (!started.ok) { setState({ status: 'edit', failure: started }); return }
      flow.current = started.value.flow
      setState({
        status: 'waiting', flow: started.value.flow, url: started.value.url,
        ...(started.value.kind === 'device' ? { code: started.value.code } : {}),
      })
      return
    }
    const answer = existing === undefined ? await commands.connect(input) : await commands.check(existing.id, values)
    if (!alive.current) return
    if (answer.ok) finish(answer.value)
    else setState({ status: 'edit', failure: answer })
  }

  const failure = state.status === 'edit' ? state.failure : undefined
  const at = failure === undefined ? undefined : failureField(failure)
  const fieldsShown = method?.fields ?? []
  const secretField = fieldsShown.find(field => field.kind === 'secret')?.key ?? fieldsShown[0]?.key
  /** `place` is `'address'` or a sign-in field key. */
  const errorUnder = (place: string): ReactNode => {
    if (failure === undefined) return null
    const here = place === 'address' ? at === 'address' && typedAddress : at === 'secret' && place === secretField
    return here ? <span className={css.fieldError} role="alert">{failureText(t, failure)}</span> : null
  }
  const general = failure !== undefined
    && !(at === 'address' && typedAddress) && !(at === 'secret' && secretField !== undefined)
  const helpUrl = method?.helpPath === undefined ? undefined : helpAddress(baseUrl, method.helpPath)
  const title = existing === undefined ? t('connect.title', { name: app.name }) : t('connect.again', { name: app.name })

  return (
    <Dialog
      soft
      title={title}
      size="md"
      closeLabel={t('close')}
      onClose={onClose}
      onSubmit={() => { void submit() }}
      head={(
        <div className={css.dialogHead}>
          <AppMark name={app.name} mark={mark} />
          <div>
            <h2 className={css.blockTitle}>{title}</h2>
            <div className={css.meta}>{typedAddress ? t('connect.direct') : t('connect.directVendor', { name: app.name })}</div>
          </div>
        </div>
      )}
      footer={state.status === 'done'
        ? <Button variant="primary" onClick={onClose}>{t('connect.done')}</Button>
        : (
          <>
            <span className={css.footNote}>{t('connect.asks')}</span>
            <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <Button variant="primary" loading={state.status === 'working'} disabled={missing || busy} onClick={() => { void submit() }}>
              {state.status === 'working' ? t('connect.checking') : t('connect')}
            </Button>
          </>
        )}
    >
      {state.status === 'done' ? (
        <div className={css.notice} data-tone="success" role="status">
          <CircleCheck size={16} aria-hidden="true" />
          <span>{state.account === '' ? t('connect.connected') : t('connect.connectedAs', { account: state.account })}</span>
        </div>
      ) : (
        <div className={css.form}>
          {app.auth.length > 1 && existing === undefined && (
            <div className={css.field}>
              <span className={css.label}>{t('connect.method')}</span>
              <SegmentedControl
                id="connect-method"
                label={t('connect.method')}
                value={methodId}
                onChange={(next) => { setMethodId(next); setValues({}); setState({ status: 'edit' }) }}
                options={app.auth.map(item => ({ value: item.id, label: local(item.label, zh) }))}
              />
            </div>
          )}
          {typedAddress && (
            <label className={css.field}>
              <span className={css.label}>{app.server.kind === 'editable' ? t('connect.addressOptional') : t('connect.address')}</span>
              <Input
                data-autofocus=""
                value={baseUrl}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder={app.server.placeholder ?? app.server.url}
                disabled={busy || existing !== undefined}
                onChange={(event) => { setBaseUrl(event.target.value) }}
              />
              {errorUnder('address')}
            </label>
          )}
          {fieldsShown.map(field => (
            <div key={field.key} className={css.field}>
              <label className={css.label} htmlFor={`connect-${field.key}`}>{local(field.label, zh)}</label>
              <div className={css.secret}>
                <Input
                  id={`connect-${field.key}`}
                  type={field.kind === 'secret' && !shown.has(field.key) ? 'password' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={field.placeholder}
                  disabled={busy}
                  value={values[field.key] ?? ''}
                  onChange={(event) => {
                    const { value } = event.target
                    setValues(current => ({ ...current, [field.key]: value }))
                  }}
                />
                {field.kind === 'secret' && (
                  <IconButton
                    icon={shown.has(field.key) ? EyeOff : Eye}
                    label={t(shown.has(field.key) ? 'connect.hide' : 'connect.show', { name: local(field.label, zh) })}
                    pressed={shown.has(field.key)}
                    onClick={() => {
                      setShown((current) => {
                        const next = new Set(current)
                        if (!next.delete(field.key)) next.add(field.key)
                        return next
                      })
                    }}
                  />
                )}
              </div>
              {errorUnder(field.key)}
            </div>
          ))}
          {method !== undefined && (method.help !== undefined || method.helpPath !== undefined || (method.scopes?.length ?? 0) > 0) && (
            <div className={css.help}>
              {method.help === undefined ? null : local(method.help, zh)}
              {(method.scopes?.length ?? 0) > 0 && <> {t('connect.scopes', { scopes: (method.scopes ?? []).join(', ') })}</>}
              {helpUrl !== undefined && <> <a className={css.link} href={helpUrl} target="_blank" rel="noreferrer">{t('connect.openPage')}</a></>}
            </div>
          )}
          {existing === undefined && (
            <div className={css.field}>
              <span className={css.label}>{t('connect.who')}</span>
              <SegmentedControl
                id="connect-access"
                label={t('connect.who')}
                value={access}
                onChange={setAccess}
                options={[{ value: 'member', label: t('access.member') }, { value: 'space', label: t('access.space') }]}
              />
            </div>
          )}
          {state.status === 'waiting' && (() => {
            const signInUrl = safeWebUrl(state.url)
            return (
              <div className={css.field} role="status">
                <span className={css.label}>{t('connect.waiting')}</span>
                {state.code !== undefined && <><span className={css.help}>{t('connect.typeCode')}</span><span className={css.userCode}>{state.code}</span></>}
                {signInUrl !== undefined && (
                  <a className={css.link} href={signInUrl} target="_blank" rel="noopener noreferrer">{t('connect.openSignIn')}</a>
                )}
              </div>
            )
          })()}
          {general && <div className={css.notice} data-tone="danger" role="alert">{failureText(t, failure)}</div>}
        </div>
      )}
    </Dialog>
  )
}
