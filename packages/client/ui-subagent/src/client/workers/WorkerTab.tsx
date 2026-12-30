/**
 * A worker in the right panel: its tab chip, live Markdown transcript, inline approvals,
 * InputBar-style composer, and quiet metadata pills.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, ArrowUp, ChevronRight, Eye, EyeOff, Folder, GitBranch, RefreshCw, Square,
} from 'lucide-react'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { formatReadableWorkspaceName } from '@moonweaveai/orsus-api-session-controller/readable-names'
import {
  Button, cliFailureWords, ErrorBar, isComposingKey, MarkdownText, TextShimmer, toolDisplayName,
  type MarkdownLabels,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { HarnessLocalizedText, HarnessTranscriptItem } from '@moonweaveai/orsus-subagent/harness-types'
import type { NS } from '../locales.ts'
import { isLive, type WorkerActions, type WorkersState } from './store.ts'
import { CliLogo, workerDot } from './CliLogo.tsx'
import { useNow } from './WorkerDock.tsx'
import { formatElapsed } from './time.ts'
import { ModelChoice } from './ModelChoice.tsx'
import css from './workers.module.css'

/** Injected into the tab title chip. */
export type WorkerTabTitleInjected = {
  readonly hooks: { readonly workers: ObservableSnapshot<WorkersState> }
}

/** Injected into the tab body. */
export type WorkerTabInjected = { readonly hooks: { readonly workers: ObservableSnapshot<WorkersState> } }
  & Pick<WorkerActions, 'watchTranscript' | 'send' | 'stop' | 'answer' | 'keep' | 'chooseModel' | 'allowConversation' | 'dismissError'>
  & {
    /** Open a terminal with this sign-in command typed in; `false` when no terminal can open. */
    readonly signIn: (command: string) => boolean
    /** A Host-supplied text in the language on screen. */
    readonly resolveText: (text: HarnessLocalizedText) => string
  }

const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^[0-9a-f]{32}$/iu
const OPAQUE_PATH_RE = /(?:^|[/\\])(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})(?:[/\\]|$)/iu
const REMOTE_HOST_PATH_RE = /^([A-Za-z0-9._-]+):(\/.*)$/u

function folderName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

/**
 * Format a worker's working directory for display without leaking raw session or temp UUIDs.
 * @param cwd - raw worker working directory.
 * @param tempLabel - localized label for UUID-only scratch directories.
 * @returns readable display label and hover tooltip.
 */
function readableWorkerWorkspace(cwd: string, tempLabel: string): { readonly label: string; readonly title: string } {
  const remoteMatch = REMOTE_HOST_PATH_RE.exec(cwd)
  if (remoteMatch !== null) {
    const [, host, remotePath] = remoteMatch
    const leaf = folderName(remotePath ?? '')
    return { label: `${host}:${leaf}`, title: cwd }
  }
  const leaf = folderName(cwd)
  if (UUID_SEGMENT_RE.test(leaf) || OPAQUE_PATH_RE.test(cwd)) {
    return { label: tempLabel, title: tempLabel }
  }
  const readable = formatReadableWorkspaceName(cwd, { fallback: tempLabel })
  return { label: readable, title: cwd }
}

/**
 * The worker tab chip title in the right sidebar strip: product icon, product name, and live compact status indicator.
 * @param props - dockkit tab info, worker snapshot hook, and locale translator.
 * @returns the compact tab title fragment.
 */
export function WorkerTabTitle({
  useResource, useTabInfo, useWorkers, t,
}: PropsRuntime<'sidebar.right.pane.tab.title'> & InjectFace<WorkerTabTitleInjected> & PropsLocale<typeof NS>) {
  const { tab } = useTabInfo()
  const runId = useResource<'cliworker'>(tab.contentId).value?.runId
  const run = useWorkers(state => state.runs.find(item => item.runId === runId))
  const agent = useWorkers(state => state.agents.find(item => item.id === run?.harnessId))
  const asking = useWorkers(state => runId !== undefined && state.approvals.some(item => item.runId === runId))
  const live = run !== undefined && isLive(run)
  const now = useNow(live)
  if (run === undefined) return <span>{tab.title}</span>
  const name = agent?.displayName ?? run.harnessId
  const statusLabel = asking
    ? t('worker.state.asking')
    : live
      ? formatElapsed((run.endedAt ?? now) - (run.startedAt ?? run.createdAt), t)
      : run.status === 'failed'
        ? t('worker.state.failed')
        : undefined
  return (
    <span className={css.tabChip}>
      <CliLogo id={run.harnessId} dot={workerDot(run.status, asking)} />
      <span className={css.tabChipName}>{name}</span>
      {statusLabel !== undefined && (
        <span className={css.tabChipBadge} data-state={asking ? 'warning' : run.status === 'failed' ? 'error' : 'ongoing'}>
          {statusLabel}
        </span>
      )}
    </span>
  )
}

function Failure({ text, name, onSignIn, onUpdate, onRetry, t }: {
  readonly text: string
  readonly name: string
  readonly onSignIn?: (() => void) | undefined
  readonly onUpdate?: (() => void) | undefined
  readonly onRetry?: (() => void) | undefined
  readonly t: TranslateNS<typeof NS>
}) {
  const words = cliFailureWords(text, name, t)
  const summary = words?.text ?? t('worker.failedPlain', { name })
  const showUpdate = onUpdate !== undefined && text.includes('category: too-old')
  return (
    <div className={css.failureNotice} role="alert">
      <span className={css.failureIcon} aria-hidden="true"><AlertTriangle size={15} /></span>
      <div className={css.failureCopy}>
        <div className={css.failureSummary}>{summary}</div>
        <details className={css.failureDetails}>
          <summary>{t('worker.failure.details')}</summary>
          <pre className={css.failureCode}>{text}</pre>
        </details>
      </div>
      <div className={css.failureActions}>
        {words?.signIn === true && onSignIn !== undefined && (
          <Button size="sm" variant="secondary" onClick={onSignIn}>{t('worker.signIn')}</Button>
        )}
        {showUpdate && (
          <Button size="sm" variant="secondary" onClick={onUpdate}>{t('worker.update')}</Button>
        )}
        {onRetry !== undefined && (
          <Button size="sm" variant="secondary" icon={<RefreshCw size={13} />} onClick={onRetry}>{t('retry')}</Button>
        )}
      </div>
    </div>
  )
}

function Entry({ item, name, streaming, markdownLabels, onSignIn, onUpdate, onRetry, t }: {
  readonly item: HarnessTranscriptItem
  readonly name: string
  readonly streaming: boolean
  readonly markdownLabels: MarkdownLabels
  readonly onSignIn?: (() => void) | undefined
  readonly onUpdate?: (() => void) | undefined
  readonly onRetry?: (() => void) | undefined
  readonly t: TranslateNS<typeof NS>
}) {
  switch (item.kind) {
    case 'user':
      return (
        <div className={css.saidRow}>
          <div className={css.said}>{item.text}</div>
        </div>
      )
    case 'text':
      return (
        <div className={css.answer}>
          <MarkdownText text={item.text} streaming={streaming} labels={markdownLabels} />
        </div>
      )
    case 'error':
      return <Failure text={item.text} name={name} onSignIn={onSignIn} onUpdate={onUpdate} onRetry={onRetry} t={t} />
    case 'read':
      return <div className={css.note}>{t('worker.read.done', { count: String(item.messages) })}</div>
    case 'thinking':
      return (
        <details className={css.step}>
          <summary><ChevronRight size={12} aria-hidden="true" />{t('worker.thinking')}</summary>
          <div className={css.stepBody}>{item.text}</div>
        </details>
      )
    case 'tool':
      return (
        <details className={css.step} data-status={item.status}>
          <summary>
            <ChevronRight size={12} aria-hidden="true" />
            <span className={css.stepName}>{toolDisplayName(item.name)}</span>
            {item.status !== 'completed' && <span className={css.stepState}>{t(`worker.tool.${item.status}`)}</span>}
          </summary>
          {item.input !== undefined && <pre className={css.stepBody}>{item.input}</pre>}
          {item.output !== undefined && <pre className={css.stepBody}>{item.output}</pre>}
        </details>
      )
    case 'files':
      return (
        <details className={css.step} open>
          <summary><ChevronRight size={12} aria-hidden="true" />{t('worker.files', { count: String(item.files.length) })}</summary>
          <ul className={css.files}>
            {item.files.map(file => (
              <li key={file.path}>
                <span title={file.path}>{folderName(file.path)}</span>
                <span className={css.added}>+{file.insertions}</span>
                <span className={css.removed}>-{file.deletions}</span>
              </li>
            ))}
          </ul>
        </details>
      )
  }
}

/** The body of one worker tab. */
export function WorkerTab({
  useResource, useTabInfo, useWorkers, watchTranscript, send, stop, answer, chooseModel, allowConversation, dismissError, signIn,
  resolveText, t,
}: PropsRuntime<'sidebar.right.pane.tab'> & InjectFace<WorkerTabInjected> & PropsLocale<typeof NS>) {
  const { tab } = useTabInfo()
  const runId = useResource<'cliworker'>(tab.contentId).value?.runId
  const run = useWorkers(state => state.runs.find(item => item.runId === runId))
  const items = useWorkers(state => runId === undefined ? undefined : state.transcripts[runId])
  const approvals = useWorkers(state => state.approvals)
  const agent = useWorkers(state => state.agents.find(item => item.id === run?.harnessId))
  const error = useWorkers(state => state.error)
  const [draft, setDraft] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const following = useRef(true)

  const markdownLabels = useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel: t('worker.markdown.copy'),
      copiedLabel: t('worker.markdown.copied'),
      toolbarLabels: {
        codeLabel: t('worker.markdown.code'),
        wrapLabel: t('worker.markdown.wrap'),
        unwrapLabel: t('worker.markdown.unwrap'),
      },
    },
    footnotes: t('worker.markdown.footnotes'),
  }), [t])

  useEffect(() => runId === undefined ? undefined : watchTranscript(runId), [runId, watchTranscript])
  useEffect(() => {
    const box = scroller.current
    if (box !== null && following.current) box.scrollTop = box.scrollHeight
  }, [items, approvals])
  useEffect(() => {
    const el = textareaRef.current
    if (el === null) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [draft])

  const live = run !== undefined && isLive(run)
  const now = useNow(live)
  if (run === undefined) return <div className={css.tabEmpty}>{runId === undefined ? '' : t('worker.gone')}</div>

  const asking = approvals.filter(item => item.runId === run.runId)
  const name = agent?.displayName ?? run.harnessId
  const lastUserMessage = items === undefined
    ? undefined
    : [...items].reverse().find((item): item is Extract<HarnessTranscriptItem, { readonly kind: 'user' }> => item.kind === 'user')?.text
  const retryText = lastUserMessage ?? run.label

  const submit = (): void => {
    const message = draft.trim()
    if (message === '') return
    setDraft('')
    void send(run.runId, message).then((sent) => { if (!sent) setDraft(current => current === '' ? message : current) })
  }

  const retryRun = (): void => {
    if (run.modelRefused === true) {
      void chooseModel(run.runId, null)
      return
    }
    if (retryText !== undefined && retryText.trim() !== '') {
      void send(run.runId, retryText)
    }
  }

  const workspace = readableWorkerWorkspace(run.cwd, t('worker.workspace.temp'))
  const canSend = draft.trim() !== ''

  return (
    <div className={css.tab} data-worker-tab={run.runId}>
      {error !== undefined && (
        <ErrorBar onDismiss={dismissError}>{error === 'worker.actionFailed' ? t('worker.actionFailed') : error}</ErrorBar>
      )}
      <div className={css.scroll} ref={scroller} onScroll={(event) => {
        const box = event.currentTarget
        following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40
      }}>
        {items?.map((item, index) => (
          <Entry
            key={index}
            item={item}
            name={name}
            streaming={live && index === items.length - 1}
            markdownLabels={markdownLabels}
            t={t}
            onSignIn={agent?.signInCommand === undefined ? undefined : () => { signIn(agent.signInCommand ?? '') }}
            onUpdate={agent?.updateCommand === undefined ? undefined : () => { signIn(agent.updateCommand ?? '') }}
            onRetry={!live && retryText !== undefined ? retryRun : undefined}
          />
        ))}
        {asking.map(question => (
          <div key={question.approvalId} className={css.question} role="group" aria-label={t('worker.state.asking')}>
            <div className={css.questionText}>{t('worker.question', { name, tool: toolDisplayName(question.toolName) })}</div>
            <div className={css.questionDetail}>
              {question.displayReason === undefined ? question.reason : resolveText(question.displayReason)}
            </div>
            {question.similar !== undefined && (
              <div className={css.questionDetail}>{t('worker.similar', { scope: resolveText(question.similar) })}</div>
            )}
            <div className={css.questionActions}>
              <Button size="sm" variant="primary" onClick={() => { void answer(question.approvalId, 'allow') }}>{t('worker.allowOnce')}</Button>
              {question.similar !== undefined && (
                <>
                  <Button size="sm" variant="secondary" onClick={() => { void answer(question.approvalId, 'allow-session') }}>{t('worker.allowSession')}</Button>
                  <Button size="sm" variant="secondary" onClick={() => { void answer(question.approvalId, 'allow-always') }}>{t('worker.allowAlways')}</Button>
                </>
              )}
              {question.similar === undefined && question.workerAllowance !== false && (
                <Button size="sm" variant="secondary" onClick={() => { void answer(question.approvalId, 'allow-worker') }}>{t('worker.allowWorker')}</Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => { void answer(question.approvalId, 'deny') }}>{t('worker.deny')}</Button>
            </div>
          </div>
        ))}
        {run.modelRefused === true && (
          <div className={css.questionActions}>
            <Button size="sm" variant="primary" onClick={() => { void chooseModel(run.runId, null) }}>{t('worker.model.useDefault', { name })}</Button>
          </div>
        )}
        {live && asking.length === 0 && (
          <div className={css.workingRow} role="status">
            <span className={css.workingDot} aria-hidden="true" />
            <TextShimmer>{t(`worker.state.${run.status}`)}</TextShimmer>
            <span className={css.workingElapsed}>{formatElapsed((run.endedAt ?? now) - (run.startedAt ?? run.createdAt), t)}</span>
          </div>
        )}
      </div>
      <div className={css.composerWrap}>
        <div className={css.composer}>
          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            aria-label={t('worker.message', { name })}
            placeholder={live ? t('worker.message', { name }) : t('worker.continue', { name })}
            onChange={(event) => { setDraft(event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !isComposingKey(event)) {
                event.preventDefault()
                submit()
              }
            }}
          />
          <div className={css.composerRow}>
            <span className={css.model}>
              {agent?.takesModel === true
                ? (
                  <ModelChoice
                    value={run.requestedModel}
                    models={agent.models}
                    label={t('worker.model')}
                    defaultLabel={run.model ?? t('worker.model.default')}
                    customLabel={t('worker.model.custom')}
                    customPlaceholder={t('worker.model.customPlaceholder')}
                    onChange={(model) => { void chooseModel(run.runId, model) }}
                  />
                )
                : run.model !== undefined && <span className={css.modelLabel}>{run.model}</span>}
            </span>
            {live && !canSend
              ? (
                <button
                  type="button"
                  className={css.composerCircleBtn}
                  data-action="stop"
                  aria-label={t('worker.stop')}
                  onClick={() => { void stop(run.runId) }}
                >
                  <Square size={12} fill="currentColor" aria-hidden="true" />
                </button>
              )
              : (
                <>
                  {live && (
                    <button
                      type="button"
                      className={css.composerCircleBtn}
                      data-action="stop"
                      aria-label={t('worker.stop')}
                      onClick={() => { void stop(run.runId) }}
                    >
                      <Square size={12} fill="currentColor" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className={css.composerCircleBtn}
                    data-action="send"
                    aria-label={t('worker.send')}
                    disabled={!canSend}
                    onClick={submit}
                  >
                    <ArrowUp size={15} aria-hidden="true" />
                  </button>
                </>
              )}
          </div>
        </div>
        <footer className={css.tabFoot}>
          {run.conversation?.startsWith('session:') === true && (
            <button
              type="button"
              className={css.metaPill}
              aria-pressed={run.readConversation === true}
              onClick={() => { void allowConversation(run.runId, run.readConversation !== true) }}
            >
              {run.readConversation === true
                ? <Eye size={12} aria-hidden="true" />
                : <EyeOff size={12} aria-hidden="true" />}
              <span>{run.readConversation === true ? t('worker.read') : t('worker.read.isolated')}</span>
            </button>
          )}
          <span className={css.metaPillStatic} title={workspace.title}>
            <Folder size={12} aria-hidden="true" />
            <span>{workspace.label}</span>
          </span>
          {(run.worktreeBranch ?? run.branch) !== undefined && (
            <span className={css.metaPillStatic} title={run.worktreeBranch ?? run.branch}>
              <GitBranch size={12} aria-hidden="true" />
              <span>{run.worktreeBranch ?? run.branch}</span>
            </span>
          )}
        </footer>
      </div>
    </div>
  )
}
