/** Connectors tab: MCP servers with connection state, reconnect, OAuth sign-in, and adding a local server. */
import { useEffect, useState, type ReactNode } from 'react'
import { ErrorBar, Button, Checkbox, EmptyState, ErrorState, Input, kit, Modal, Skeleton, StateDot, Tag, type StateDotState, type TagTone } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { McpServerView } from '@moonweaveai/orsus-api-remotes/client'
import {
  BLANK_DRAFT, HOST_OAUTH_CHANNEL, draftConfig, draftIssue, fill, hostCallbackUrl, returnsToHost, type ConnectorDraft, type DraftIssue,
} from './connectors-draft.ts'
import type { ConnectorsFace, ConnectorsState, DraftTest } from './connectors-store.ts'
import type { ConnectorsLocaleKey } from './connectors-locales.ts'
import css from './ConnectorsSection.module.css'

/** Props of the Connectors tab. */
export type ConnectorsSectionProps = PropsRuntime<'plugins.tab'> & PropsLocale<'pluginConnectors'> & InjectFace<ConnectorsFace>

type Translate = ConnectorsSectionProps['t']

/** The injected actions, without the reactive source the renderer binds as a hook. */
type Actions = Omit<ConnectorsFace, 'hooks'>

const STATUS: Record<NonNullable<McpServerView['connection']>['status'], { dot: StateDotState; tone: TagTone; key: ConnectorsLocaleKey }> = {
  connecting: { dot: 'ongoing', tone: 'neutral', key: 'statusConnecting' },
  connected: { dot: 'done', tone: 'success', key: 'statusConnected' },
  reconnecting: { dot: 'warning', tone: 'warning', key: 'statusReconnecting' },
  failed: { dot: 'error', tone: 'danger', key: 'statusFailed' },
}

const ISSUE_KEYS: Record<DraftIssue, ConnectorsLocaleKey> = {
  name: 'issueName', command: 'issueCommand', url: 'issueUrl', redirect: 'issueRedirect',
}

const RAW_ERROR_RULES: readonly (readonly [RegExp, ConnectorsLocaleKey])[] = [
  [/\[ORSUS_MCP_NO_PYTHON\]|no\s+python|python3?['"`]?\s+not\s+found/i, 'errNoPython'],
  [/\[ORSUS_MCP_NO_UV\]|uvx?['"`]?\s+not\s+found|missing\s+uv\b/i, 'errNoUv'],
  [/\[ORSUS_MCP_PROXY_ERROR\]|socksio|socks5?h?:\/\/|proxy\s+(?:error|refused|unreachable|connect)/i, 'errProxy'],
  [/\[ORSUS_MCP_(?:UNREACHABLE|TIMEOUT)\]|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT)|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch\s+failed|socket\s+hang\s+up/i, 'errUnreachable'],
  [/\bENOENT\b|\bEACCES\b|\bEPERM\b/i, 'errProgramMissing'],
]

const LOOKS_RAW_ERROR = /\[[A-Z0-9_]{5,}\]|UND_ERR_|ECONN|ENOTFOUND|ETIMEDOUT|ENOENT|\bat\s+\S+:\d+:\d+|TypeError:/

function plainConnectorError(t: Translate, raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  for (const [pattern, key] of RAW_ERROR_RULES) {
    if (pattern.test(trimmed)) return t(key)
  }
  const firstLine = trimmed.split(/\r?\n/, 1)[0]?.trim() ?? ''
  return LOOKS_RAW_ERROR.test(trimmed) ? t('errUnreachable') : firstLine
}

/** One server's connection, sign-in and result line, with its actions. */
function ServerRow({ server, face, state, t, confirm, awaiting, onSignIn }: {
  readonly server: McpServerView
  readonly face: Actions
  readonly state: ConnectorsState
  readonly t: Translate
  readonly confirm: (kind: 'remove' | 'revoke', server: string) => void
  readonly awaiting: boolean
  readonly onSignIn: (server: string) => void
}): ReactNode {
  const { name, connection } = server
  const busy = state.busy[name]
  const oauth = state.oauth[name]
  const notice = state.notices[name]
  const status = connection === undefined ? undefined : STATUS[connection.status]
  return (
    <li className={css.row} data-connector={name}>
      <div className={css.head}>
        <span className={css.name}>{name}</span>
        {status === undefined
          ? <Tag tone="quiet">{t('statusUnknown')}</Tag>
          : <Tag tone={status.tone}><StateDot state={status.dot} size={8} />{t(status.key)}</Tag>}
        {connection === undefined ? null : <span className={css.meta}>{fill(t('tools'), { count: connection.toolCount })}</span>}
        {connection === undefined || connection.failedAttempts === 0 ? null
          : <span className={css.meta}>{fill(t('attempts'), { count: connection.failedAttempts, max: connection.maxAttempts })}</span>}
      </div>
      {connection?.lastError === undefined ? null : (
        <p className={css.error} title={connection.lastError}>{plainConnectorError(t, connection.lastError)}</p>
      )}
      {oauth === undefined ? null : (
        <p className={css.meta}>
          {oauth.signedIn ? t('signedIn') : t('signedOut')}
          {oauth.scope === undefined ? '' : ` · ${fill(t('scope'), { scope: oauth.scope })}`}
          {oauth.signedIn && oauth.scope === undefined ? ` · ${t('scopeUnset')}` : ''}
          {oauth.expiresAt === undefined ? '' : ` · ${fill(t('expires'), { time: new Date(oauth.expiresAt).toLocaleString() })}`}
          {oauth.signedIn && oauth.refreshable ? ` · ${t('refreshable')}` : ''}
        </p>
      )}
      {server.removable || server.entryId === undefined ? null : <p className={css.meta}>{t('fromBundle')}</p>}
      <div className={css.actions}>
        <Button variant="secondary" size="sm" disabled={busy !== undefined} aria-label={fill(t('reconnectFor'), { name })}
          onClick={() => { face.reconnect(name) }}>{t('reconnect')}</Button>
        {!server.oauth ? null : oauth?.signedIn === true
          ? <Button variant="secondary" size="sm" disabled={busy !== undefined} aria-label={fill(t('signOutFor'), { name })}
            onClick={() => { confirm('revoke', name) }}>{t('signOut')}</Button>
          : <Button variant="secondary" size="sm" disabled={busy !== undefined || awaiting} aria-label={fill(t('signInFor'), { name })}
            onClick={() => { onSignIn(name) }}>{t('signIn')}</Button>}
        {!server.removable ? null : (
          <Button variant="danger-text" size="sm" disabled={busy !== undefined} aria-label={fill(t('removeFor'), { name })}
            onClick={() => { confirm('remove', name) }}>{t('remove')}</Button>
        )}
      </div>
      {notice === undefined ? null : notice.tone === 'error' ? (
        <ErrorBar onDismiss={() => { face.dismissNotice(name) }}>
          {fill(t(notice.key), { error: notice.detail ?? '', detail: notice.detail ?? '' })}
        </ErrorBar>
      ) : (
        <p className={css.ok} role="status">
          {fill(t(notice.key), { error: notice.detail ?? '', detail: notice.detail ?? '' })}
        </p>
      )}
    </li>
  )
}

/** Inline step after the authorization page opened: paste the address the browser was sent to. */
function CallbackStep({ name, face, t, url, onDone }: {
  readonly name: string
  readonly face: Actions
  readonly t: Translate
  readonly url: string
  readonly onDone: () => void
}): ReactNode {
  const [text, setText] = useState('')
  const [working, setWorking] = useState(false)
  return (
    <div className={css.callback} role="group" aria-label={fill(t('callbackTitle'), { name })}>
      <p className={css.strong}>{fill(t('callbackTitle'), { name })}</p>
      <p className={css.meta}>{t('callbackHint')}</p>
      <Input aria-label={t('callbackLabel')} placeholder={t('callbackExample')} value={text} spellCheck={false}
        onChange={(event) => { setText(event.target.value) }} />
      <div className={css.actions}>
        <Button variant="primary" size="sm" disabled={working || text.trim() === ''}
          onClick={() => {
            setWorking(true)
            void face.completeSignIn(name, text).then((done) => {
              setWorking(false)
              if (done) onDone()
            }, () => { setWorking(false) })
          }}>{t('callbackFinish')}</Button>
        <SignInPageButtons t={t} url={url} onDone={onDone} />
      </div>
    </div>
  )
}

/** Open the sign-in page again, or leave the step. */
function SignInPageButtons({ t, url, onDone }: {
  readonly t: Translate
  readonly url: string
  readonly onDone: () => void
}): ReactNode {
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => { window.open(url, '_blank', 'noopener,noreferrer') }}>{t('openAgain')}</Button>
      <Button variant="ghost" size="sm" onClick={onDone}>{t('cancel')}</Button>
    </>
  )
}

/** Inline step while the browser finishes the sign-in through the Host's own callback route. */
function WaitingStep({ name, t, url, onDone }: {
  readonly name: string
  readonly t: Translate
  readonly url: string
  readonly onDone: () => void
}): ReactNode {
  return (
    <div className={css.callback} role="group" aria-label={fill(t('callbackTitle'), { name })}>
      <p className={css.strong}>{fill(t('callbackTitle'), { name })}</p>
      <p className={css.meta} role="status">{t('waitingHint')}</p>
      <div className={css.actions}>
        <SignInPageButtons t={t} url={url} onDone={onDone} />
      </div>
    </div>
  )
}

/** The add-local-server dialog: fields, a test connection, and the add. */
function AddDialog({ face, t, onClose }: { readonly face: Actions; readonly t: Translate; readonly onClose: () => void }): ReactNode {
  const [draft, setDraft] = useState<ConnectorDraft>(BLANK_DRAFT)
  const [testing, setTesting] = useState(false)
  const [adding, setAdding] = useState(false)
  const [test, setTest] = useState<DraftTest | undefined>(undefined)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const issue = draftIssue(draft)
  const edit = (change: Partial<ConnectorDraft>): void => {
    setDraft(current => ({ ...current, ...change }))
    setTest(undefined)
    setFailure(undefined)
  }
  const busy = testing || adding
  let testLine: ReactNode = null
  if (test?.kind === 'refused') testLine = <ErrorBar onDismiss={() => { setTest(undefined) }}>{fill(t('testRefused'), { error: plainConnectorError(t, test.message) })}</ErrorBar>
  else if (test?.result.ok === true) {
    testLine = <p className={css.ok} role="status">{fill(t('testPassed'), { count: test.result.tools.length, ms: test.result.durationMs })}</p>
  } else if (test !== undefined) {
    const { error } = test.result as { error: string }
    testLine = <ErrorBar onDismiss={() => { setTest(undefined) }}>{fill(t('testFailed'), { error: plainConnectorError(t, error) })}</ErrorBar>
  }
  return (
    <Modal open onClose={() => { if (!busy) onClose() }} title={t('addTitle')} closeLabel={t('close')} description={t('addDescription')}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
          <Button variant="secondary" disabled={busy || issue !== undefined}
            onClick={() => {
              setTesting(true)
              setTest(undefined)
              void face.test(draftConfig(draft)).then(
                (outcome) => { setTest(outcome); setTesting(false) },
                (error: unknown) => { setTest({ kind: 'refused', message: error instanceof Error ? error.message : String(error) }); setTesting(false) },
              )
            }}>{testing ? t('testing') : t('testConnection')}</Button>
          <Button variant="primary" disabled={busy || issue !== undefined}
            onClick={() => {
              setAdding(true)
              setFailure(undefined)
              void face.add(draftConfig(draft)).then(
                (outcome) => {
                  setAdding(false)
                  if (outcome.kind === 'added') onClose()
                  else setFailure(outcome.message)
                },
                (error: unknown) => {
                  setAdding(false)
                  setFailure(error instanceof Error ? error.message : String(error))
                },
              )
            }}>{adding ? t('adding') : t('addConfirm')}</Button>
        </>
      )}>
      <div className={css.form}>
        <label className={css.field}>
          <span className={css.label}>{t('fieldName')}</span>
          <Input data-modal-autofocus aria-label={t('fieldName')} value={draft.serverName} spellCheck={false}
            onChange={(event) => { edit({ serverName: event.target.value }) }} />
          <span className={css.meta}>{issue === 'name' && draft.serverName !== '' ? t(ISSUE_KEYS.name) : t('fieldNameHint')}</span>
        </label>
        <div className={css.field} role="group" aria-label={t('fieldTransport')}>
          <span className={css.label}>{t('fieldTransport')}</span>
          <kit.Segmented
            aria-label={t('fieldTransport')}
            value={draft.transport}
            onChange={(transport) => { edit({ transport }) }}
            items={[
              { id: 'stdio', label: t('transportStdio') },
              { id: 'streamable-http', label: t('transportHttp') },
            ]}
          />
        </div>
        {draft.transport === 'stdio' ? (
          <>
            <label className={css.field}>
              <span className={css.label}>{t('fieldCommand')}</span>
              <Input aria-label={t('fieldCommand')} value={draft.command} spellCheck={false}
                onChange={(event) => { edit({ command: event.target.value }) }} />
            </label>
            <label className={css.field}>
              <span className={css.label}>{t('fieldArgs')}</span>
              <textarea className={css.textarea} aria-label={t('fieldArgs')} rows={3} value={draft.args} spellCheck={false}
                onChange={(event) => { edit({ args: event.target.value }) }} />
              <span className={css.meta}>{t('fieldArgsHint')}</span>
            </label>
            <p className={css.warning}>{t('stdioWarning')}</p>
          </>
        ) : (
          <>
            <label className={css.field}>
              <span className={css.label}>{t('fieldUrl')}</span>
              <Input aria-label={t('fieldUrl')} value={draft.url} spellCheck={false} placeholder={t('fieldUrlExample')}
                onChange={(event) => { edit({ url: event.target.value }) }} />
            </label>
            <Checkbox
              label={t('fieldOauth')}
              checked={draft.oauth}
              onChange={(checked) => {
                edit({
                  oauth: checked,
                  ...checked && draft.redirectUrl === '' ? { redirectUrl: hostCallbackUrl(window.location.origin) } : {},
                })
              }}
            />
            {!draft.oauth ? null : (
              <>
                <label className={css.field}>
                  <span className={css.label}>{t('fieldRedirect')}</span>
                  <Input aria-label={t('fieldRedirect')} value={draft.redirectUrl} spellCheck={false}
                    onChange={(event) => { edit({ redirectUrl: event.target.value }) }} />
                </label>
                <label className={css.field}>
                  <span className={css.label}>{t('fieldScope')}</span>
                  <Input aria-label={t('fieldScope')} value={draft.scope} spellCheck={false}
                    onChange={(event) => { edit({ scope: event.target.value }) }} />
                  <span className={css.meta}>{t('fieldScopeHint')}</span>
                </label>
              </>
            )}
          </>
        )}
        <p className={css.meta}>{t('headersNote')}</p>
        {issue === undefined || issue === 'name' ? null : <p className={css.error}>{t(ISSUE_KEYS[issue])}</p>}
        {testLine}
        {failure === undefined ? null : <ErrorBar onDismiss={() => { setFailure(undefined) }}>{fill(t('addFailed'), { error: failure })}</ErrorBar>}
      </div>
    </Modal>
  )
}

/**
 * Render the Connectors tab.
 * @param props - the tab's owner props, locale, and injected state and actions.
 * @returns the server list with its dialogs.
 */
export function ConnectorsSection(props: ConnectorsSectionProps): ReactNode {
  const { t } = props
  const face: Actions = props
  const state = props.useConnectors(snapshot => snapshot)
  const [adding, setAdding] = useState(false)
  const [confirming, setConfirming] = useState<{ kind: 'remove' | 'revoke'; server: string } | undefined>(undefined)
  const [awaiting, setAwaiting] = useState<{ server: string; url: string; viaHost: boolean } | undefined>(undefined)
  useEffect(() => { props.ensure() }, [props.ensure])
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return undefined
    const channel = new BroadcastChannel(HOST_OAUTH_CHANNEL)
    channel.onmessage = () => {
      setAwaiting(undefined)
      face.reload()
    }
    return () => { channel.close() }
  }, [face.reload])
  const startSignIn = (server: string): void => {
    void face.beginSignIn(server).then((start) => {
      if (start.kind !== 'redirect') return
      setAwaiting({ server, url: start.url, viaHost: returnsToHost(start.url, window.location.origin) })
      window.open(start.url, '_blank', 'noopener,noreferrer')
    })
  }
  let body: ReactNode
  if (state.status === 'idle' || state.status === 'loading' && state.servers.length === 0) {
    body = (
      <div className={css.loading} role="status">
        <span className={css.srOnly}>{t('loading')}</span>
        {[0, 1, 2].map(row => <Skeleton key={row} height={32} width="100%" />)}
      </div>
    )
  } else if (state.status === 'error') {
    body = (
      <ErrorState
        compact
        title={t('loadFailedTitle')}
        desc={fill(t('loadFailed'), { error: state.error ?? '' })}
        retryLabel={t('retry')}
        onRetry={face.reload}
      />
    )
  } else if (state.servers.length === 0) {
    body = (
      <EmptyState
        compact
        illustration="apps"
        title={t('empty')}
        body={t('emptyBody')}
        action={<Button variant="primary" size="sm" onClick={() => { setAdding(true) }}>{t('add')}</Button>}
      />
    )
  } else {
    body = (
      <ul className={css.list}>
        {state.servers.map(server => (
          <ServerRow key={server.name} server={server} face={face} state={state} t={t}
            awaiting={awaiting !== undefined}
            confirm={(kind, name) => { setConfirming({ kind, server: name }) }} onSignIn={startSignIn} />
        ))}
      </ul>
    )
  }
  return (
    <section className={css.section}>
      <div className={css.toolbar}>
        <div>
          <h2 className={css.title}>{t('title')}</h2>
          <p className={css.meta}>{t('intro')}</p>
        </div>
        <div className={css.actions}>
          <Button variant="ghost" size="sm" onClick={face.reload}>{t('refresh')}</Button>
          {/* The empty view carries the same command. */}
          {state.status === 'ready' && state.servers.length === 0 ? null
            : <Button variant="primary" size="sm" onClick={() => { setAdding(true) }}>{t('add')}</Button>}
        </div>
      </div>
      {awaiting === undefined ? null : awaiting.viaHost
        ? <WaitingStep name={awaiting.server} t={t} url={awaiting.url} onDone={() => { setAwaiting(undefined) }} />
        : <CallbackStep name={awaiting.server} face={face} t={t} url={awaiting.url} onDone={() => { setAwaiting(undefined) }} />}
      {body}
      {!adding ? null : <AddDialog face={face} t={t} onClose={() => { setAdding(false) }} />}
      {confirming === undefined ? null : (
        <Modal open onClose={() => { setConfirming(undefined) }} closeLabel={t('close')}
          title={fill(t(confirming.kind === 'remove' ? 'confirmRemoveTitle' : 'confirmRevokeTitle'), { name: confirming.server })}
          description={t(confirming.kind === 'remove' ? 'confirmRemoveBody' : 'confirmRevokeBody')}
          footer={(
            <>
              <Button variant="ghost" data-modal-autofocus onClick={() => { setConfirming(undefined) }}>{t('cancel')}</Button>
              <Button variant="danger-solid" onClick={() => {
                if (confirming.kind === 'remove') face.remove(confirming.server)
                else face.revoke(confirming.server)
                setConfirming(undefined)
              }}>{t('confirm')}</Button>
            </>
          )} />
      )}
    </section>
  )
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Connectors tab and plugin configuration section copy. */
    'pluginConnectors': ConnectorsLocaleKey
  }
}
