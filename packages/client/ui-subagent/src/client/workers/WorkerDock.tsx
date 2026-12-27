/** The pill above the composer ("2 running") and the list it opens upward: state, time, stop and open. */
import { useEffect, useRef, useState } from 'react'
import { ChevronUp, Square } from 'lucide-react'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { Button, ErrorBar, IconButton, useDismissOnOutsidePointer } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from '../locales.ts'
import { isLive, sessionWorkers, type WorkerActions, type WorkersState } from './store.ts'
import { CliLogo, workerDot } from './CliLogo.tsx'
import { cliReference } from './mentions.ts'
import { formatElapsed } from './time.ts'
import css from './workers.module.css'

/** Injected into the dock. */
export type WorkerDockInjected = {
  readonly hooks: { readonly workers: ObservableSnapshot<WorkersState> }
  readonly openWorker: (runId: string) => void
} & Pick<WorkerActions, 'stop' | 'clearMention' | 'clearFinished' | 'dismissError'>

/** @returns the current time, ticking once a second while `active`. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [active])
  return now
}

/** One Session's workers above its composer. */
export function WorkerDock({
  sessionId, inputActions, useWorkers, openWorker, stop, clearMention, dismissError, clearFinished, t,
}: PropsRuntime<'conversation.input.dock'> & InjectFace<WorkerDockInjected> & PropsLocale<typeof NS>) {
  const all = useWorkers(state => state.runs)
  const approvals = useWorkers(state => state.approvals)
  const agents = useWorkers(state => state.agents)
  const error = useWorkers(state => state.error)
  const mention = useWorkers(state => state.mention?.sessionId === sessionId ? state.mention.agent : undefined)
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useDismissOnOutsidePointer(root, open, setOpen)
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      const dock = root.current
      const focusInside = dock?.contains(document.activeElement) === true
      setOpen(false)
      if (focusInside) dock.querySelector<HTMLButtonElement>('[data-worker-pill]')?.focus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [open])
  useEffect(() => {
    if (mention === undefined) return
    inputActions.insertReference(cliReference(mention), inputActions.captureInsertion())
    clearMention()
  }, [mention, inputActions, clearMention])

  const cleared = useWorkers(state => state.cleared)
  const runs = sessionWorkers(all, sessionId).filter(run => isLive(run) || !cleared.includes(run.runId))
  const asking = new Set(approvals.map(item => item.runId))
  const waiting = runs.filter(run => asking.has(run.runId))
  const running = runs.filter(run => isLive(run) && !asking.has(run.runId))
  const now = useNow(open && running.length > 0)
  if (runs.length === 0) return null
  const [count, key, dot] = waiting.length > 0
    ? [waiting.length, 'worker.pill.asking', 'warning'] as const
    : running.length > 0
      ? [running.length, 'worker.pill.running', 'ongoing'] as const
      : [runs.length, 'worker.pill.done', 'idle'] as const
  const ordered = [...waiting, ...running, ...runs.filter(run => !isLive(run) && !asking.has(run.runId))]
  return (
    <div className={css.dock} ref={root}>
      {open && (
        <div className={css.list} role="list" aria-label={t('worker.title')}>
          {ordered.some(run => !isLive(run)) && (
            <div className={css.listHead}>
              <Button variant="ghost" size="xs"
                onClick={() => { clearFinished(ordered.filter(run => !isLive(run)).map(run => run.runId)) }}>
                {t('worker.clearFinished')}
              </Button>
            </div>
          )}
          {ordered.map((run) => {
            const name = agents.find(agent => agent.id === run.harnessId)?.displayName ?? run.harnessId
            const state = asking.has(run.runId) ? t('worker.state.asking') : t(`worker.state.${run.status}`)
            return (
              <div key={run.runId} role="listitem" className={css.listRow}>
                <button type="button" className={css.listOpen} onClick={() => { setOpen(false); openWorker(run.runId) }}>
                  <CliLogo id={run.harnessId} dot={workerDot(run.status, asking.has(run.runId))} />
                  <span className={css.listText}>
                    <span className={css.listTitle}>{run.label}</span>
                    <span className={css.listMeta}>
                      {name} · {state} · {formatElapsed((run.endedAt ?? now) - (run.startedAt ?? run.createdAt), t)}
                    </span>
                  </span>
                </button>
                {isLive(run) && (
                  <IconButton icon={Square} label={t('worker.stop')} size="xs" onClick={() => { void stop(run.runId) }} />
                )}
              </div>
            )
          })}
        </div>
      )}
      <button type="button" className={css.pill} aria-expanded={open} onClick={() => { setOpen(value => !value) }} data-worker-pill="">
        <span className={css.pillDot} data-state={dot} aria-hidden="true" />
        {t(key, { count: String(count) })}
        <ChevronUp size={14} aria-hidden="true" />
      </button>
      {error !== undefined && (
        <ErrorBar onDismiss={dismissError}>{error === 'worker.actionFailed' ? t('worker.actionFailed') : error}</ErrorBar>
      )}
    </div>
  )
}
