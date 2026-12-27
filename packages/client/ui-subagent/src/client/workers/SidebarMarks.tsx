/** The marks of a Session row's workers. */
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type { HarnessRunRecord } from '@moonweaveai/orsus-subagent/harness-types'
import type { InjectFace, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import { isLive, sessionWorkers, type WorkersState } from './store.ts'
import { CliLogo, workerDot } from './CliLogo.tsx'
import css from './workers.module.css'

const SHOWN = 3

type MarksFace = InjectFace<{ hooks: { workers: ObservableSnapshot<WorkersState> } }>

/** Up to three CLI agents of the given workers, the working ones first. */
function Marks({ runs, useWorkers }: { readonly runs: readonly HarnessRunRecord[] } & MarksFace) {
  const approvals = useWorkers(state => state.approvals)
  const agents = useWorkers(state => state.agents)
  if (runs.length === 0) return null
  const byAgent = new Map<string, HarnessRunRecord>()
  for (const run of [...runs].sort((left, right) => Number(isLive(right)) - Number(isLive(left)))) {
    if (!byAgent.has(run.harnessId)) byAgent.set(run.harnessId, run)
  }
  const shown = [...byAgent.values()].slice(0, SHOWN)
  return (
    <span className={css.marks} title={[...byAgent.keys()].map(id => agents.find(agent => agent.id === id)?.displayName ?? id).join(' · ')}>
      {shown.map(run => (
        <CliLogo key={run.harnessId} id={run.harnessId}
          dot={isLive(run) ? workerDot(run.status, approvals.some(item => item.runId === run.runId)) : undefined} />
      ))}
    </span>
  )
}

/** The marks of a Session row. */
export function SidebarMarks({ sessionId, useWorkers }: PropsRuntime<'sidebar.session.row.badge'> & MarksFace) {
  return <Marks runs={sessionWorkers(useWorkers(state => state.runs), sessionId)} useWorkers={useWorkers} />
}

/** The marks of a Messages conversation row. */
export function ChannelMarks({ channelId, useWorkers }: PropsRuntime<'messages.row.badge'> & MarksFace) {
  const runs = useWorkers(state => state.runs)
  return <Marks runs={runs.filter(run => run.channelId === channelId)} useWorkers={useWorkers} />
}
