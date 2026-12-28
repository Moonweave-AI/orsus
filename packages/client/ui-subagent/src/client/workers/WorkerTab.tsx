/** A worker in the right panel: its task, live transcript, permission questions, its own composer and its folder. */
import { useEffect, useRef, useState } from 'react'
import { ArrowUp, ChevronRight, Folder, GitBranch, Square } from 'lucide-react'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { Button, cliFailureWords, ErrorBar, IconButton, isComposingKey, Switch, TextShimmer, toolDisplayName } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { HarnessLocalizedText, HarnessTranscriptItem } from '@moonweaveai/orsus-subagent/harness-types'
import type { NS } from '../locales.ts'
import { isLive, type WorkerActions, type WorkersState } from './store.ts'
import { CliLogo, workerDot } from './CliLogo.tsx'
import { useNow } from './WorkerDock.tsx'
import { formatElapsed } from './time.ts'
import { ModelChoice } from './ModelChoice.tsx'
import css from './workers.module.css'

/** Injected into the tab body. */
export type WorkerTabInjected = { readonly hooks: { readonly workers: ObservableSnapshot<WorkersState> } }
  & Pick<WorkerActions, 'watchTranscript' | 'send' | 'stop' | 'answer' | 'keep' | 'chooseModel' | 'allowConversation' | 'dismissError'>
  & {
    /** Open a terminal with this sign-in command typed in; `false` when no terminal can open. */
    readonly signIn: (command: string) => boolean
    /** A Host-supplied text in the language on screen. */
    readonly resolveText: (text: HarnessLocalizedText) => string
  }

function folderName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

function Failure({ text, name, onSignIn, onUpdate, t }: {
  readonly text: string
  readonly name: string
  readonly onSignIn?: (() => void) | undefined
  readonly onUpdate?: (() => void) | undefined
  readonly t: TranslateNS<typeof NS>
}) {
  const words = cliFailureWords(text, name, t)
  const summary = words?.text ?? t('worker.failedPlain', { name })
  const showUpdate = onUpdate !== undefined && text.includes('category: too-old')
  return (
    <div className={css.failure} role="alert">
      {summary}
      {words?.signIn === true && onSignIn !== undefined && (
        <div className={css.failureAction}><Button size="sm" variant="secondary" onClick={onSignIn}>{t('worker.signIn')}</Button></div>
      )}
      {showUpdate && (
        <div className={css.failureAction}><Button size="sm" variant="secondary" onClick={onUpdate}>{t('worker.update')}</Button></div>
      )}
      <details className={css.failureDetails}><summary>{t('worker.failure.details')}</summary>{text}</details>
    </div>
  )
}

function Entry({ item, name, onSignIn, onUpdate, t }: {
  readonly item: HarnessTranscriptItem
  readonly name: string
  readonly onSignIn?: (() => void) | undefined
  readonly onUpdate?: (() => void) | undefined
  readonly t: TranslateNS<typeof NS>
}) {
  switch (item.kind) {
    case 'user': return <div className={css.said}>{item.text}</div>
    case 'text': return <div className={css.answer}>{item.text}</div>
    case 'error': return <Failure text={item.text} name={name} onSignIn={onSignIn} onUpdate={onUpdate} t={t} />
    case 'read': return <div className={css.note}>{t('worker.read.done', { count: String(item.messages) })}</div>
    case 'thinking': return (
      <details className={css.step}>
        <summary><ChevronRight size={12} aria-hidden="true" />{t('worker.thinking')}</summary>
        <div className={css.stepBody}>{item.text}</div>
      </details>
    )
    case 'tool': return (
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
    case 'files': return (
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
  useResource, useTabInfo, useWorkers, watchTranscript, send, stop, answer, keep, chooseModel, allowConversation, dismissError, signIn,
  resolveText, t,
}: PropsRuntime<'sidebar.right.pane.tab'> & InjectFace<WorkerTabInjected> & PropsLocale<typeof NS>) {
  const { tab } = useTabInfo()
  const runId = useResource<'cliworker'>(tab.contentId).value?.runId
  const run = useWorkers(state => state.runs.find(item => item.runId === runId))
  const items = useWorkers(state => runId === undefined ? undefined : state.transcripts[runId])
  const approvals = useWorkers(state => state.approvals)
  const agent = useWorkers(state => state.agents.find(item => item.id === run?.harnessId))
  const kept = useWorkers(state => runId !== undefined && state.kept.includes(runId))
  const error = useWorkers(state => state.error)
  const [draft, setDraft] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  useEffect(() => runId === undefined ? undefined : watchTranscript(runId), [runId, watchTranscript])
  useEffect(() => {
    const box = scroller.current
    if (box !== null && following.current) box.scrollTop = box.scrollHeight
  }, [items, approvals])
  const live = run !== undefined && isLive(run)
  const now = useNow(live)
  if (run === undefined) return <div className={css.tabEmpty}>{runId === undefined ? '' : t('worker.gone')}</div>
  const asking = approvals.filter(item => item.runId === run.runId)
  const name = agent?.displayName ?? run.harnessId
  const submit = (): void => {
    const message = draft.trim()
    if (message === '') return
    setDraft('')
    void send(run.runId, message).then((sent) => { if (!sent) setDraft(current => current === '' ? message : current) })
  }
  return (
    <div className={css.tab} data-worker-tab={run.runId}>
      <header className={css.tabHead}>
        <CliLogo id={run.harnessId} dot={workerDot(run.status, asking.length > 0)} />
        <span className={css.tabName}>{name}</span>
        <span className={css.tabMeta}>
          {t(`worker.startedBy.${run.startedBy ?? 'agent'}`)} · {asking.length > 0 ? t('worker.state.asking') : t(`worker.state.${run.status}`)}
          {' · '}{formatElapsed((run.endedAt ?? now) - (run.startedAt ?? run.createdAt), t)}
        </span>
        <Button size="xs" variant={kept ? 'secondary' : 'ghost'} aria-pressed={kept} className={css.keep}
          onClick={() => { keep(run.runId, !kept) }}>{t('worker.keepOpen')}</Button>
      </header>
      {error !== undefined && (
        <ErrorBar onDismiss={dismissError}>{error === 'worker.actionFailed' ? t('worker.actionFailed') : error}</ErrorBar>
      )}
      <div className={css.scroll} ref={scroller} onScroll={(event) => {
        const box = event.currentTarget
        following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40
      }}>
        {items?.map((item, index) => (
          <Entry key={index} item={item} name={name} t={t}
            onSignIn={agent?.signInCommand === undefined ? undefined : () => { signIn(agent.signInCommand ?? '') }}
            onUpdate={agent?.updateCommand === undefined ? undefined : () => { signIn(agent.updateCommand ?? '') }} />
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
        {live && asking.length === 0 && <div className={css.working}><TextShimmer>{t(`worker.state.${run.status}`)}</TextShimmer></div>}
      </div>
      <div className={css.composer}>
        <textarea rows={2} value={draft} aria-label={t('worker.message', { name })}
          placeholder={live ? t('worker.message', { name }) : t('worker.continue', { name })}
          onChange={(event) => { setDraft(event.currentTarget.value) }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !isComposingKey(event)) {
              event.preventDefault()
              submit()
            }
          }} />
        <div className={css.composerRow}>
          <span className={css.model}>
            {agent?.takesModel === true
              ? <ModelChoice value={run.requestedModel} models={agent.models} label={t('worker.model')}
                defaultLabel={run.model ?? t('worker.model.default')} onChange={(model) => { void chooseModel(run.runId, model) }} />
              : run.model ?? ''}
          </span>
          {live && <IconButton icon={Square} label={t('worker.stop')} onClick={() => { void stop(run.runId) }} />}
          <IconButton icon={ArrowUp} label={t('worker.send')} disabled={draft.trim() === ''} onClick={submit} />
        </div>
      </div>
      <footer className={css.tabFoot}>
        {run.conversation?.startsWith('session:') === true && (
          <span>
            <Switch size="sm" checked={run.readConversation === true} label={t('worker.read')}
              onChange={(allowed: boolean) => { void allowConversation(run.runId, allowed) }} />
            {t('worker.read')}
          </span>
        )}
        <span title={run.cwd}><Folder size={12} aria-hidden="true" />{folderName(run.cwd)}</span>
        {(run.worktreeBranch ?? run.branch) !== undefined && (
          <span><GitBranch size={12} aria-hidden="true" />{run.worktreeBranch ?? run.branch}</span>
        )}
      </footer>
    </div>
  )
}
