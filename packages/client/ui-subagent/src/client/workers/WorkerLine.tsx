/** The chat line of one worker: "[mark] Started <name> · <task>", with its live state; a click opens it. */
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { CliFailureWords } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { ChatWorkerInput } from '@moonweaveai/orsus-client-ui-chat/client'
import type {} from '@moonweaveai/orsus-client-ui-tool/client'
import type { WorkersState } from './store.ts'
import { CliLogo, workerDot } from './CliLogo.tsx'
import css from './workers.module.css'

/** Injected into every worker line. */
export interface WorkerLineInjected {
  readonly hooks: { readonly workers: ObservableSnapshot<WorkersState> }
  readonly openWorker: (runId: string) => void
  /** A recorded failure in words, when Orsus wrote it. */
  readonly explain: (recorded: string, name: string) => CliFailureWords | undefined
  /** Plain localized fallback sentence when the CLI failure did not match a structured category. */
  readonly failedPlain?: ((name: string) => string) | undefined
  readonly detailsLabel: () => string
}

declare module '@moonweaveai/orsus-client-ui-chat/client' {
  interface ChatWorkerInjected extends WorkerLineInjected {}
}

type LineProps = InjectFace<WorkerLineInjected> & PropsLocale<'chat'> & ChatWorkerInput

/** One worker's line; also the `conversation.chat.worker` Factory. */
export function WorkerLine(props: LineProps) {
  const { runId, harnessId, task, event, useWorkers, openWorker, explain, failedPlain, detailsLabel, t } = props
  const run = useWorkers(state => state.runs.find(item => item.runId === runId))
  const id = run?.harnessId ?? harnessId
  const name = useWorkers(state => state.agents.find(agent => agent.id === id)?.displayName) ?? id
  const asking = useWorkers(state => state.approvals.some(item => item.runId === runId))
  const dot = run === undefined ? event === 'unavailable' || event === 'failed' ? 'error' : undefined : workerDot(run.status, asking)
  const recorded = event === 'failed' ? run?.diagnostic : undefined
  const words = recorded === undefined
    ? undefined
    : explain(recorded, name) ?? (failedPlain === undefined ? undefined : { text: failedPlain(name), signIn: false })
  return (
    <>
      <button type="button" className={css.line} disabled={runId === ''} onClick={() => { openWorker(runId) }} data-worker-line={event}>
        <CliLogo id={id} dot={dot} />
        <span className={css.lineVerb}>{t(`message.worker.${event}`)}</span>
        <span className={css.lineName}>{name}</span>
        <span className={css.lineTask}>{run?.label ?? task}</span>
      </button>
      {words !== undefined && <Failure words={words} recorded={recorded} label={detailsLabel()} />}
    </>
  )
}

/** A failure in words, with the recorded text behind a disclosure. */
function Failure({ words, recorded, label }: {
  readonly words: CliFailureWords
  readonly recorded: string | undefined
  readonly label: string
}) {
  return (
    <div className={css.lineError}>
      {words.text}
      <details className={css.failureDetails}>
        <summary>{label}</summary>
        <div className={css.lineRecorded}>{recorded}</div>
      </details>
    </div>
  )
}

function parse(text: string | undefined): Readonly<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(text ?? '')
    return typeof value === 'object' && value !== null ? value as Readonly<Record<string, unknown>> : {}
  } catch (_partialArguments) {
    return {}
  }
}

function stripWorkerIds(message: string): string {
  return message
    .replace(/ ?"?\b(?:hrun-[\w-]+|(?:session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b"?/giu, '')
    .trim()
}

/** Injected into the `dispatch_harness` row. */
export interface WorkerCallInjected extends Pick<WorkerLineInjected, 'explain' | 'failedPlain' | 'detailsLabel'> {
  /** Name of a CLI agent. */
  readonly nameOf: (harnessId: string) => string
}

/** The `dispatch_harness` call in the transcript. */
export function WorkerCallRow(props: PropsRuntime<'tool.call.toolview'> & PropsRenderFactories & WorkerCallInjected) {
  const { renderFactorySlot, explain, failedPlain, detailsLabel, nameOf } = props
  const settled = props.phase === 'result' ? props.block : undefined
  const args = parse(props.phase === 'start' ? props.block.argsRaw : settled?.call?.argsRaw)
  const text = settled?.content.map(part => part.type === 'text' ? part.text : '').join('') ?? ''
  const runId = /hrun-[\w-]+/u.exec(text)?.[0] ?? ''
  const failed = settled?.isError === true
  const harnessId = typeof args['harness'] === 'string' ? args['harness'] : ''
  const recorded = failed ? stripWorkerIds(text) : ''
  const displayName = nameOf(harnessId)
  const words = recorded === ''
    ? undefined
    : explain(recorded, displayName) ?? (failedPlain === undefined ? undefined : { text: failedPlain(displayName), signIn: false })
  return (
    <>
      {renderFactorySlot('conversation.chat.worker', {
        runId,
        harnessId,
        task: typeof args['description'] === 'string' ? args['description'] : '',
        event: failed ? 'failed' : runId === '' ? 'starting' : 'started',
      })}
      {words !== undefined && <Failure words={words} recorded={recorded} label={detailsLabel()} />}
    </>
  )
}
