/** The `session-tools` tab body: restore points with "revert all" and "branch from here", the artifacts list, and a side chat. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, FileTypeIcon, Modal, PathLabel, Tag } from '@moonweaveai/cantilune-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type {
  SessionArtifactsValue, SessionRestorePoint, SessionRestorePointsValue, SessionRestoreValue, SessionSideChatValue, SideChatId,
} from '@moonweaveai/cantilune-api-remotes/client'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { fileAddressFor } from '@moonweaveai/cantilune-util-workspace-path'
import { parseSessionToolsAddress } from './session-tools.ts'
import type { NS } from './locales.ts'
import css from './SessionToolsTab.module.css'

/** A Remote answer as the generated client returns it. */
export type Answer<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message: string } }

/** The Session Remotes the views call, bound by the plugin. */
export interface SessionToolsApi {
  restorePoints: (sessionId: SessionId) => Promise<Answer<SessionRestorePointsValue>>
  restore: (sessionId: SessionId, point: number) => Promise<Answer<SessionRestoreValue>>
  artifacts: (sessionId: SessionId) => Promise<Answer<SessionArtifactsValue>>
  sideChat: (sessionId: SessionId, sideChatId: SideChatId | undefined, text: string) => Promise<Answer<SessionSideChatValue>>
  closeSideChat: (sideChatId: SideChatId) => Promise<Answer<void>>
  /** Fork the Session at an event and open the new Session. */
  branch: (sessionId: SessionId, atSeq: number | undefined) => Promise<void>
}

/** The injected face of the tab body. */
export interface SessionToolsInjected {
  api: SessionToolsApi
}

/** The body's composed props. */
export type SessionToolsTabProps = PropsRuntime<'sidebar.right.pane.tab'> & InjectFace<SessionToolsInjected> & PropsLocale<typeof NS>
type Translate = SessionToolsTabProps['t']

/** One asynchronous read: loading, the value, or the Host's reason. */
type Load<T> = { readonly state: 'loading' } | { readonly state: 'ready'; readonly value: T } | { readonly state: 'failed'; readonly message: string }

function useLoad<T>(read: () => Promise<Answer<T>>): [Load<T>, () => void] {
  const [load, setLoad] = useState<Load<T>>({ state: 'loading' })
  const [round, setRound] = useState(0)
  const reader = useRef(read)
  reader.current = read
  useEffect(() => {
    let live = true
    setLoad({ state: 'loading' })
    reader.current().then((answer) => {
      if (live) setLoad(answer.ok ? { state: 'ready', value: answer.value } : { state: 'failed', message: answer.error.message })
    }, (error: unknown) => {
      if (live) setLoad({ state: 'failed', message: error instanceof Error ? error.message : String(error) })
    })
    return () => { live = false }
  }, [round])
  return [load, useCallback(() => { setRound(value => value + 1) }, [])]
}

function Failed({ message, retry, t }: { readonly message: string; readonly retry: () => void; readonly t: Translate }): ReactNode {
  return (
    <div className={css.failure} role="alert">
      <span>{t('tools.failed', { reason: message })}</span>
      <Button size="sm" variant="outline" onClick={retry}>{t('presented.retry')}</Button>
    </div>
  )
}

/** The Session, Host calls, and translation each view receives from the tab body. */
interface ViewProps {
  readonly sessionId: SessionId
  readonly api: SessionToolsApi
  readonly t: Translate
}

function RestoreView({ sessionId, api, t }: ViewProps): ReactNode {
  const [load, reload] = useLoad(() => api.restorePoints(sessionId))
  const [confirming, setConfirming] = useState<SessionRestorePoint | null>(null)
  const [outcome, setOutcome] = useState<{ readonly ok: boolean; readonly text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const points = load.state === 'ready' ? [...load.value.points].reverse() : []
  // "Revert all" returns to the first turn's start; later points exist only after later turns.
  const first = load.state === 'ready' ? load.value.points.find(point => point.kind === 'turn-start' && point.restorable) : undefined
  const revertAll = first === undefined ? undefined : () => { setConfirming(first) }
  const restore = (point: SessionRestorePoint): void => {
    setBusy(true)
    void api.restore(sessionId, point.seq).then((answer) => {
      setOutcome(answer.ok
        ? { ok: true, text: t('tools.restore.done', { files: String(answer.value.files), skipped: String(answer.value.unrestorable) }) }
        : { ok: false, text: t('tools.restore.refused', { reason: answer.error.message }) })
      setConfirming(null)
      reload()
    }).finally(() => { setBusy(false) })
  }
  return (
    <div className={css.root} data-session-tools="restore">
      <div className={css.bar}>
        <span>{t('tools.restore.count', { count: String(points.length) })}</span>
        <Button size="sm" variant="outline" disabled={revertAll === undefined || busy} onClick={revertAll}>
          {t('tools.restore.revertAll')}
        </Button>
      </div>
      {outcome === null ? null : <p className={css.note} role={outcome.ok ? 'status' : 'alert'}>{outcome.text}</p>}
      {load.state === 'loading' ? <p className={css.note} role="status">{t('tools.loading')}</p> : null}
      {load.state === 'failed' ? <Failed message={load.message} retry={reload} t={t} /> : null}
      {load.state === 'ready' && points.length === 0 ? <p className={css.note}>{t('tools.restore.empty')}</p> : null}
      <ul className={css.list}>
        {points.map(point => (
          <li key={point.seq} className={css.row} data-restore-point={point.seq}>
            <span className={css.grow}>
              <span className={css.title}>{t(point.kind === 'turn-start' ? 'tools.restore.turnStart' : 'tools.restore.beforeRestore', { turn: String(point.turn) })}</span>
              {point.restorable ? null : <Tag tone="quiet">{t('tools.restore.unavailable')}</Tag>}
            </span>
            <Button size="sm" variant="ghost" disabled={!point.restorable || busy} onClick={() => { setConfirming(point) }}
              aria-label={t('tools.restore.restoreTurn', { turn: String(point.turn) })}>{t('tools.restore.restore')}</Button>
            <Button size="sm" variant="ghost" disabled={busy} aria-label={t('tools.restore.branchTurn', { turn: String(point.turn) })}
              onClick={() => { void api.branch(sessionId, point.cutSeq) }}>{t('tools.restore.branch')}</Button>
          </li>
        ))}
      </ul>
      {confirming === null ? null : (
        <Modal open onClose={() => { setConfirming(null) }} title={t('tools.restore.confirmTitle', { turn: String(confirming.turn) })}
          closeLabel={t('tools.close')} description={t('tools.restore.confirmBody')}
          footer={(
            <>
              <Button variant="outline" onClick={() => { setConfirming(null) }}>{t('tools.cancel')}</Button>
              <Button variant="primary" autoFocus disabled={busy} onClick={() => { restore(confirming) }}>{t('tools.restore.restore')}</Button>
            </>
          )} />
      )}
    </div>
  )
}

function ArtifactsView({ sessionId, api, t, openFile }: ViewProps & { readonly openFile: (path: string) => void }): ReactNode {
  const [load, reload] = useLoad(() => api.artifacts(sessionId))
  const value = load.state === 'ready' ? load.value : undefined
  return (
    <div className={css.root} data-session-tools="artifacts">
      {load.state === 'loading' ? <p className={css.note} role="status">{t('tools.loading')}</p> : null}
      {load.state === 'failed' ? <Failed message={load.message} retry={reload} t={t} /> : null}
      {value !== undefined && value.artifacts.length === 0 ? <p className={css.note}>{t('tools.artifacts.empty')}</p> : null}
      {value === undefined || value.expiredTurns.length === 0 ? null : (
        <p className={css.note}>{t('tools.artifacts.expired', { turns: value.expiredTurns.join(', ') })}</p>
      )}
      <ul className={css.list}>
        {value?.artifacts.map(artifact => (
          <li key={`${artifact.kind}:${artifact.seq}:${artifact.path}`} className={css.row} data-artifact={artifact.path}>
            <FileTypeIcon path={artifact.path} size={14} />
            <button type="button" className={`${css.grow} ${css.open}`} onClick={() => { openFile(artifact.path) }}
              aria-label={t('presented.previewButton', { name: artifact.display ?? artifact.path })}>
              <span className={css.title}><PathLabel path={artifact.display ?? artifact.path} /></span>
              <span className={css.meta}>{t('tools.artifacts.turn', { turn: String(artifact.turn) })}
                {artifact.description === undefined ? '' : ` · ${artifact.description}`}</span>
            </button>
            <Tag tone={artifact.kind === 'presented' ? 'info' : 'neutral'}>{t(artifact.kind === 'presented' ? 'tools.artifacts.presented' : 'tools.artifacts.changed')}</Tag>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** One exchange of the side chat. */
interface Exchange { readonly question: string; readonly reply: string | null; readonly failure: string | null }

function ChatView({ sessionId, api, t }: ViewProps): ReactNode {
  const [text, setText] = useState('')
  const [exchanges, setExchanges] = useState<readonly Exchange[]>([])
  const [id, setId] = useState<SideChatId>()
  const [pending, setPending] = useState(false)
  const open = useRef<SideChatId>()
  open.current = id
  // Closing the tab discards the in-memory conversation; nothing of it was written to the Session.
  useEffect(() => () => { if (open.current !== undefined) void api.closeSideChat(open.current) }, [api])
  const ask = (): void => {
    const question = text.trim()
    if (question === '' || pending) return
    setText('')
    setPending(true)
    setExchanges(list => [...list, { question, reply: null, failure: null }])
    const settle = (change: Partial<Exchange>): void => {
      setExchanges(list => list.map((item, at) => at === list.length - 1 ? { ...item, ...change } : item))
    }
    void api.sideChat(sessionId, id, question).then((answer) => {
      if (answer.ok) { setId(answer.value.sideChatId); settle({ reply: answer.value.reply }) }
      else settle({ failure: answer.error.message })
    }, (error: unknown) => {
      settle({ failure: error instanceof Error ? error.message : String(error) })
    }).finally(() => { setPending(false) })
  }
  return (
    <div className={css.root} data-session-tools="chat">
      <p className={css.note}>{t('tools.chat.about')}</p>
      <ul className={css.list} aria-live="polite">
        {exchanges.map((item, at) => (
          <li key={at} className={css.exchange}>
            <p className={css.question}>{item.question}</p>
            {item.reply === null && item.failure === null ? <p className={css.note} role="status">{t('tools.chat.thinking')}</p> : null}
            {item.reply === null ? null : <p className={css.reply}>{item.reply}</p>}
            {item.failure === null ? null : <p className={css.note} role="alert">{t('tools.failed', { reason: item.failure })}</p>}
          </li>
        ))}
      </ul>
      <form className={css.compose} onSubmit={(event) => { event.preventDefault(); ask() }}>
        <input className={css.input} value={text} placeholder={t('tools.chat.placeholder')} aria-label={t('tools.chat.placeholder')}
          onChange={(event) => { setText(event.target.value) }} />
        <Button type="submit" size="sm" variant="primary" disabled={pending || text.trim() === ''}>{t('tools.chat.send')}</Button>
      </form>
    </div>
  )
}

/**
 * The tab body.
 * @param props - composed slot props.
 * @returns the view the tab's address names.
 */
export function SessionToolsTab({ useTabInfo, useSessions, api, t }: SessionToolsTabProps): ReactNode {
  const { tab } = useTabInfo()
  const parsed = useMemo(() => parseSessionToolsAddress(tab.contentId), [tab.contentId])
  if (parsed === undefined) throw new Error(`ui-deliverables: not a session tools address "${tab.contentId}"`)
  const { sessionId, view } = parsed
  const cwd = useSessions(sessions => sessions.byId[sessionId]?.cwd)
  if (view === 'restore') return <RestoreView sessionId={sessionId} api={api} t={t} />
  if (view === 'artifacts') return <ArtifactsView sessionId={sessionId} api={api} t={t} openFile={(path) => { tab.actions.openResource(fileAddressFor(sessionId, cwd, path)) }} />
  return <ChatView sessionId={sessionId} api={api} t={t} />
}
