/** A CLI agent's mark with the worker's state as a dot. */
import type { ReactNode } from 'react'
import { CliMark, type StateDotState } from '@moonweaveai/orsus-client-ui-primitives'
import type { HarnessRunStatus } from '@moonweaveai/orsus-subagent/harness-types'
import css from './workers.module.css'

/**
 * @param status - a worker's state.
 * @param asking - whether it waits for the person.
 * @returns the dot for that state.
 */
export function workerDot(status: HarnessRunStatus, asking = false): StateDotState {
  if (asking) return 'warning'
  if (status === 'running' || status === 'queued') return 'ongoing'
  if (status === 'completed') return 'done'
  return status === 'failed' ? 'error' : 'idle'
}

/** The mark of one CLI agent. */
export function CliLogo({ id, dot }: { readonly id: string; readonly dot?: StateDotState | undefined }) {
  return (
    <span className={css.logo} aria-hidden="true">
      <CliMark id={id} />
      {dot !== undefined && <span className={css.logoDot} data-state={dot} />}
    </span>
  )
}

const icons = new Map<string, () => ReactNode>()

/**
 * @param id - a CLI agent.
 * @returns its mark as a menu row glyph, one component for each id.
 */
export function cliIcon(id: string): () => ReactNode {
  let icon = icons.get(id)
  if (icon === undefined) {
    icon = () => <CliLogo id={id} />
    icons.set(id, icon)
  }
  return icon
}
