/** The chat line of one worker: "[mark] Started <name> · <task>", with its live state; a click opens it. */
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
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
}

declare module '@moonweaveai/orsus-client-ui-chat/client' {
  interface ChatWorkerInjected extends WorkerLineInjected {}
}

type LineProps = InjectFace<WorkerLineInjected> & PropsLocale<'chat'> & ChatWorkerInput

/** One worker's line; also the `conversation.chat.worker` Factory. */
export function WorkerLine({ runId, harnessId, task, event, useWorkers, openWorker, t }: LineProps) {
  const run = useWorkers(state => state.runs.find(item => item.runId === runId))
  const id = run?.harnessId ?? harnessId
  const name = useWorkers(state => state.agents.find(agent => agent.id === id)?.displayName) ?? id
  const asking = useWorkers(state => state.approvals.some(item => item.runId === runId))
  const dot = run === undefined ? event === 'unavailable' || event === 'failed' ? 'error' : undefined : workerDot(run.status, asking)
  return (
    <button type="button" className={css.line} disabled={runId === ''} onClick={() => { openWorker(runId) }} data-worker-line={event}>
      <CliLogo id={id} dot={dot} />
      <span className={css.lineVerb}>{t(`message.worker.${event}`)}</span>
      <span className={css.lineName}>{name}</span>
      <span className={css.lineTask}>{run?.label ?? task}</span>
    </button>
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

/** The `dispatch_harness` call in the transcript. */
export function WorkerCallRow(props: PropsRuntime<'tool.call.toolview'> & PropsRenderFactories) {
  const { renderFactorySlot } = props
  const settled = props.phase === 'result' ? props.block : undefined
  const args = parse(props.phase === 'start' ? props.block.argsRaw : settled?.call?.argsRaw)
  const text = settled?.content.map(part => part.type === 'text' ? part.text : '').join('') ?? ''
  const runId = /hrun-[\w-]+/u.exec(text)?.[0] ?? ''
  const failed = settled?.isError === true
  return (
    <>
      {renderFactorySlot('conversation.chat.worker', {
        runId,
        harnessId: typeof args['harness'] === 'string' ? args['harness'] : '',
        task: typeof args['description'] === 'string' ? args['description'] : '',
        event: failed ? 'failed' : runId === '' ? 'starting' : 'started',
      })}
      {failed && stripWorkerIds(text) !== '' && <div className={css.lineError}>{stripWorkerIds(text)}</div>}
    </>
  )
}
