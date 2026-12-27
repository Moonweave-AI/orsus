/**
 * Unified connect dialog for every app, regardless of how it connects (native account, access token, bot credentials,
 * OAuth 2.0, local REST bridge, remote MCP server, or local MCP program). Multiple connection ways appear as one
 * SegmentedControl inside this single dialog, with the recommended way selected first.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, Eye, EyeOff } from 'lucide-react'
import { ErrorBar, AppMark, Button, Dialog, IconButton, Input, SegmentedControl } from '@moonweaveai/orsus-client-ui-primitives'
import type { AppView } from '@moonweaveai/orsus-experimental-integrations'
import type { AuthValues, ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import { safeWebUrl } from '../app-views/fields.ts'
import type { InstallPluginOptions, Outcome, PluginAccessLevel } from '../controller.ts'
import { splitCommandTokens } from '../InternetInstallDialog.tsx'
import type { CustomizeT } from '../locales.ts'
import type { McpConnectorTemplate } from '../mcp-templates.ts'
import { failureField, failureText } from './failure.ts'
import { local } from './model.ts'
import type { AppsCommands, AppsFailure } from './source.ts'
import css from './directory.module.css'

/** Time between two questions about a sign-in in the browser. */
export const SIGN_IN_POLL_MS = 2000

/** Commands for connecting, testing, and managing MCP routes inside the unified app page and dialog. */
export interface McpAppCommands {
  install(id: string, options?: InstallPluginOptions): Promise<Outcome>
  testConnector(id: string, options?: InstallPluginOptions): Promise<Outcome>
  setEnabled(id: string, on: boolean): Promise<Outcome>
  remove(id: string): Promise<Outcome>
  reauth(id: string): Promise<Outcome>
  setAccess(agent: string, plugin: string, level: PluginAccessLevel): Promise<Outcome>
}

/** Props of {@link ConnectDialog}. */
export interface ConnectDialogProps {
  readonly t: CustomizeT
  /** Native app definition when available. */
  readonly app?: AppView | undefined
  /** Curated MCP connector template when available. */
  readonly mcpTemplate?: McpConnectorTemplate | undefined
  /** Display name fallback when connecting an MCP-only entry without a native AppView. */
  readonly fallbackName?: string | undefined
  /** Fallback MCP connector id (such as `mcp:custom`) when neither `app` nor `mcpTemplate` is set. */
  readonly fallbackMcpId?: string | undefined
  readonly mark?: string | undefined
  readonly commands?: AppsCommands | undefined
  readonly mcpCommands?: McpAppCommands | undefined
  /** Connection that signs in again; absent for a new account. */
  readonly existing?: ConnectionView | undefined
  readonly onClose: () => void
}

type State =
  | { readonly status: 'edit'; readonly failure?: AppsFailure | undefined; readonly customError?: string | undefined }
  | { readonly status: 'working' }
  | { readonly status: 'waiting'; readonly flow: string; readonly url: string; readonly code?: string | undefined }
  | { readonly status: 'done'; readonly account: string }

type ConnectionWay =
  | { readonly kind: 'native'; readonly id: string; readonly label: string; readonly method: AppView['auth'][number] }
  | { readonly kind: 'mcp'; readonly id: string; readonly label: string; readonly auth: 'oauth' | 'apikey' | 'local' }

/** Join the address a member typed with the token page of the app. */
function helpAddress(base: string, path: string): string | undefined {
  const trimmed = base.trim().replace(/\/+$/, '')
  return /^https?:\/\/[^/]+/i.test(trimmed) ? safeWebUrl(`${trimmed}/${path.replace(/^\/+/, '')}`) : undefined
}

/**
 * Render the unified connect dialog.
 * @param props - app and/or MCP template, commands, and optional connection being re-authenticated.
 * @returns the dialog.
 */
export function ConnectDialog({
  t, app, mcpTemplate, fallbackName, fallbackMcpId, mark, commands, mcpCommands, existing, onClose,
}: ConnectDialogProps): ReactNode {
  const zh = t('locale.code') === 'zh'
  const productName = app?.name ?? mcpTemplate?.name ?? fallbackName ?? 'App'

  const ways = useMemo<readonly ConnectionWay[]>(() => {
    const list: ConnectionWay[] = []
    if (app !== undefined && commands !== undefined) {
      for (const method of app.auth) {
        list.push({ kind: 'native', id: `native:${method.id}`, label: local(method.label, zh), method })
      }
    }
    if (existing === undefined && mcpCommands !== undefined && (mcpTemplate !== undefined || app === undefined)) {
      if (app !== undefined && mcpTemplate !== undefined) {
        list.push({ kind: 'mcp', id: `mcp:${mcpTemplate.auth}`, label: t('connect.mcpWay'), auth: mcpTemplate.auth })
      } else {
        const rec = mcpTemplate?.auth ?? 'oauth'
        const ordered: readonly ('oauth' | 'apikey' | 'local')[] = rec === 'local'
          ? ['local', 'oauth', 'apikey']
          : rec === 'apikey'
            ? ['apikey', 'oauth', 'local']
            : ['oauth', 'apikey', 'local']
        for (const mode of ordered) {
          const label = mode === 'oauth' ? t('connectorOauth') : mode === 'apikey' ? t('connectorApiKey') : t('connectorLocal')
          list.push({ kind: 'mcp', id: `mcp:${mode}`, label, auth: mode })
        }
      }
    }
    return list
  }, [app, commands, existing, mcpCommands, mcpTemplate, t, zh])

  const initialWayId = existing !== undefined && app !== undefined
    ? `native:${existing.method}`
    : ways[0]?.id ?? ''
  const [wayId, setWayId] = useState(initialWayId)
  const way = ways.find(item => item.id === wayId) ?? ways[0]

  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? app?.server.url ?? '')
  const [values, setValues] = useState<AuthValues>({})
  const [access, setAccess] = useState<'member' | 'space'>(existing?.access ?? 'member')
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set())

  // MCP connection fields (used when a `kind: 'mcp'` way is selected).
  const [mcpTarget, setMcpTarget] = useState(mcpTemplate?.target ?? '')
  const [mcpToken, setMcpToken] = useState('')
  const [mcpEnvText, setMcpEnvText] = useState('')
  const [mcpTestStatus, setMcpTestStatus] = useState<string | null>(null)
  const [testingMcp, setTestingMcp] = useState(false)

  const [state, setState] = useState<State>({ status: 'edit' })
  const flow = useRef<string | undefined>(undefined)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (flow.current !== undefined && commands !== undefined) void commands.signInCancel(flow.current)
    }
  }, [commands])

  const finish = (accountName: string): void => {
    flow.current = undefined
    setValues({})
    setMcpToken('')
    setMcpEnvText('')
    setState({ status: 'done', account: accountName })
  }

  useEffect(() => {
    if (state.status !== 'waiting' || commands === undefined) return
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    const ask = async (): Promise<void> => {
      const answer = await commands.signInState(state.flow)
      if (stopped) return
      if (!answer.ok) { flow.current = undefined; setState({ status: 'edit', failure: answer }); return }
      if (answer.value.status === 'connected') { finish(answer.value.connection.account); return }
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

  const nativeMethod = way?.kind === 'native' ? way.method : undefined
  const typedAddress = way?.kind === 'native' && app !== undefined
    && (app.server.kind === 'typed' || app.server.kind === 'editable')

  const buildMcpPayload = (): { readonly id: string; readonly options: InstallPluginOptions } | { readonly error: string } => {
    if (way?.kind !== 'mcp') return { error: t('fail.invalid-input') }
    const id = mcpTemplate?.id ?? fallbackMcpId ?? `mcp:${(app?.id ?? productName).toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`
    const trimmed = mcpTarget.trim()
    if (way.auth === 'local') {
      const { command, args } = splitCommandTokens(trimmed)
      if (command === '') return { error: t('connectorTestInvalidCmd') }
      const env: Record<string, string> = {}
      for (const line of mcpEnvText.split('\n')) {
        const eq = line.indexOf('=')
        if (eq > 0) {
          const k = line.slice(0, eq).trim()
          const v = line.slice(eq + 1).trim()
          if (k !== '') env[k] = v
        }
      }
      return {
        id,
        options: {
          auth: 'local',
          transport: 'stdio',
          target: command,
          ...(args.length > 0 ? { args } : {}),
          ...(Object.keys(env).length > 0 ? { env } : {}),
          ...(mcpTemplate === undefined ? {} : { category: mcpTemplate.category }),
        },
      }
    }
    if (!/^https?:\/\/\S+$/iu.test(trimmed)) return { error: t('connectorTestInvalidUrl') }
    const headerKey = mcpTemplate?.headerKey ?? 'Authorization'
    const tokenVal = mcpToken.trim()
    const headers = way.auth === 'apikey' && tokenVal !== ''
      ? { [headerKey]: headerKey.toLowerCase() === 'authorization' && !tokenVal.includes(' ') ? `Bearer ${tokenVal}` : tokenVal }
      : undefined
    return {
      id,
      options: {
        auth: way.auth,
        transport: 'streamable-http',
        target: trimmed,
        ...(headers === undefined ? {} : { headers }),
        ...(mcpTemplate === undefined ? {} : { category: mcpTemplate.category }),
      },
    }
  }

  const missing = way === undefined
    ? true
    : way.kind === 'native'
      ? (way.method.fields.some(field => field.required !== false && (values[field.key] ?? '').trim() === '')
        || (app?.server.kind === 'typed' && baseUrl.trim() === ''))
      : (mcpTarget.trim() === '' || (way.auth === 'apikey' && mcpToken.trim() === ''))

  const busy = state.status === 'working' || state.status === 'waiting' || testingMcp

  const runMcpTest = async (): Promise<void> => {
    if (mcpCommands === undefined || way?.kind !== 'mcp') return
    setMcpTestStatus(null)
    const built = buildMcpPayload()
    if ('error' in built) {
      setState({ status: 'edit', customError: built.error })
      return
    }
    setTestingMcp(true)
    setState({ status: 'edit' })
    const outcome = await mcpCommands.testConnector(built.id, built.options)
    if (!alive.current) return
    setTestingMcp(false)
    if (!outcome.ok) {
      setState({ status: 'edit', customError: t(outcome.key) })
      return
    }
    const val = outcome.value
    if (typeof val === 'object' && val !== null && 'ok' in val && val.ok === true && 'tools' in val && Array.isArray(val.tools)) {
      setMcpTestStatus(t('connect.mcpTestedOk', { n: val.tools.length }))
    } else {
      const msg = typeof val === 'object' && val !== null && 'error' in val && typeof val.error === 'string' && val.error !== ''
        ? val.error
        : t('connectorTestFailed')
      setState({ status: 'edit', customError: msg })
    }
  }

  const submit = async (): Promise<void> => {
    if (way === undefined || missing || busy) return
    if (way.kind === 'mcp') {
      if (mcpCommands === undefined) return
      const built = buildMcpPayload()
      if ('error' in built) {
        setState({ status: 'edit', customError: built.error })
        return
      }
      setState({ status: 'working' })
      const outcome = await mcpCommands.install(built.id, built.options)
      if (!alive.current) return
      if (outcome.ok) finish(productName)
      else setState({ status: 'edit', customError: t(outcome.key) })
      return
    }
    if (app === undefined || commands === undefined) return
    setState({ status: 'working' })
    const input = {
      app: app.id,
      method: way.method.id,
      values,
      access,
      ...(typedAddress && baseUrl.trim() !== '' ? { baseUrl: baseUrl.trim() } : {}),
    }
    if (way.method.kind === 'oauth2') {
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
    if (answer.ok) finish(answer.value.account)
    else setState({ status: 'edit', failure: answer })
  }

  const failure = state.status === 'edit' ? state.failure : undefined
  const customError = state.status === 'edit' ? state.customError : undefined
  const at = failure === undefined ? undefined : failureField(failure)
  const fieldsShown = nativeMethod?.fields ?? []
  const secretField = fieldsShown.find(field => field.kind === 'secret')?.key ?? fieldsShown[0]?.key
  const errorUnder = (place: string): ReactNode => {
    if (failure === undefined) return null
    const here = place === 'address' ? at === 'address' && typedAddress : at === 'secret' && place === secretField
    return here ? <span className={css.fieldError} role="alert">{failureText(t, failure)}</span> : null
  }
  const general = (failure !== undefined && !(at === 'address' && typedAddress) && !(at === 'secret' && secretField !== undefined))
    || customError !== undefined
  const helpUrl = nativeMethod?.helpPath === undefined ? undefined : helpAddress(baseUrl, nativeMethod.helpPath)
  const title = existing === undefined ? t('connect.title', { name: productName }) : t('connect.again', { name: productName })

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
          <AppMark name={productName} mark={mark} />
          <div>
            <h2 className={css.blockTitle}>{title}</h2>
            <div className={css.meta}>{typedAddress || way?.kind === 'mcp' ? t('connect.direct') : t('connect.directVendor', { name: productName })}</div>
          </div>
        </div>
      )}
      footer={state.status === 'done'
        ? <Button variant="primary" onClick={onClose}>{t('connect.done')}</Button>
        : (
          <>
            <span className={css.footNote}>{t('connect.asks')}</span>
            {way?.kind === 'mcp' && mcpCommands !== undefined && (
              <Button variant="secondary" loading={testingMcp} disabled={mcpTarget.trim() === '' || busy} onClick={() => { void runMcpTest() }}>
                {testingMcp ? t('testingConnection') : t('testConnection')}
              </Button>
            )}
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
          {ways.length > 1 && existing === undefined && (
            <div className={css.field}>
              <span className={css.label}>{t('connect.method')}</span>
              <SegmentedControl
                id="connect-method"
                label={t('connect.method')}
                value={way?.id ?? ''}
                onChange={(next) => {
                  setWayId(next)
                  setValues({})
                  setMcpTestStatus(null)
                  const picked = ways.find(item => item.id === next)
                  if (picked?.kind === 'mcp' && mcpTemplate !== undefined) {
                    const matchesTpl = (picked.auth === 'local') === (mcpTemplate.transport === 'stdio')
                    setMcpTarget(matchesTpl ? mcpTemplate.target : '')
                  }
                  setState({ status: 'edit' })
                }}
                options={ways.map(item => ({ value: item.id, label: item.label }))}
              />
            </div>
          )}

          {way?.kind === 'native' && (
            <>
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
              {nativeMethod !== undefined && (nativeMethod.help !== undefined || nativeMethod.helpPath !== undefined
                || (nativeMethod.scopes?.length ?? 0) > 0) && (
                <div className={css.help}>
                  {nativeMethod.help === undefined ? null : local(nativeMethod.help, zh)}
                  {(nativeMethod.scopes?.length ?? 0) > 0 && <> {t('connect.scopes', { scopes: (nativeMethod.scopes ?? []).join(', ') })}</>}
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
            </>
          )}

          {way?.kind === 'mcp' && (
            <>
              <label className={css.field}>
                <span className={css.label}>{way.auth === 'local' ? t('connectorCommand') : t('connectorUrl')}</span>
                <Input
                  data-autofocus=""
                  value={mcpTarget}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={way.auth === 'local' ? t('connectorCommandPlaceholder') : t('connectorUrlPlaceholder')}
                  disabled={busy}
                  onChange={(event) => { setMcpTarget(event.target.value); setMcpTestStatus(null) }}
                />
              </label>
              {way.auth === 'apikey' && (
                <div className={css.field}>
                  <label className={css.label} htmlFor="connect-mcp-token">{t('connectorApiKey')}</label>
                  <div className={css.secret}>
                    <Input
                      id="connect-mcp-token"
                      type={shown.has('mcpToken') ? 'text' : 'password'}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={mcpTemplate?.headerPlaceholder ?? t('connectorHeaderValuePlaceholder')}
                      disabled={busy}
                      value={mcpToken}
                      onChange={(event) => { setMcpToken(event.target.value); setMcpTestStatus(null) }}
                    />
                    <IconButton
                      icon={shown.has('mcpToken') ? EyeOff : Eye}
                      label={t(shown.has('mcpToken') ? 'connect.hide' : 'connect.show', { name: t('connectorApiKey') })}
                      pressed={shown.has('mcpToken')}
                      onClick={() => {
                        setShown((current) => {
                          const next = new Set(current)
                          if (!next.delete('mcpToken')) next.add('mcpToken')
                          return next
                        })
                      }}
                    />
                  </div>
                </div>
              )}
              {way.auth === 'local' && mcpTemplate?.envHint !== undefined && (
                <label className={css.field}>
                  <span className={css.label}>{t('envVarsLabel')}</span>
                  <Input
                    value={mcpEnvText}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={`${mcpTemplate.envHint.split(',')[0]?.trim() ?? 'API_KEY'}=...`}
                    disabled={busy}
                    onChange={(event) => { setMcpEnvText(event.target.value) }}
                  />
                  <span className={css.help}>{t('connectorEnvHint', { vars: mcpTemplate.envHint })}</span>
                </label>
              )}
              {mcpTestStatus !== null && (
                <div className={css.notice} data-tone="success" role="status">
                  <CircleCheck size={16} aria-hidden="true" />
                  <span>{mcpTestStatus}</span>
                </div>
              )}
            </>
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
          {general && <ErrorBar onDismiss={() => { setState({ status: 'edit' }) }}>{customError ?? (failure === undefined ? '' : failureText(t, failure))}</ErrorBar>}
        </div>
      )}
    </Dialog>
  )
}
