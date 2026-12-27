/** A CLI agent's mark: its initials on a neutral tile, with the worker's state as a dot. */
import type { ReactNode } from 'react'
import type { StateDotState } from '@moonweaveai/orsus-client-ui-primitives'
import type { HarnessRunStatus } from '@moonweaveai/orsus-subagent/harness-types'
import css from './workers.module.css'

const MARKS: Readonly<Record<string, readonly [string, string]>> = {
  'claude-code': ['CC', 'orange'], codex: ['Cx', 'emerald'], 'gemini-cli': ['Ge', 'indigo'], antigravity: ['Ag', 'violet'],
  opencode: ['Oc', 'slate'], cursor: ['Cu', 'slate'], grok: ['Gk', 'slate'], copilot: ['Co', 'sky'], qwen: ['Qw', 'violet'],
  kimi: ['Ki', 'sky'], goose: ['Go', 'teal'], amp: ['Am', 'rose'], cline: ['Cl', 'teal'], auggie: ['Au', 'fuchsia'],
  crush: ['Cr', 'fuchsia'], droid: ['Dr', 'amber'], pi: ['Pi', 'amber'], aider: ['Ai', 'emerald'],
}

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

/** The tile for one CLI agent. */
export function CliLogo({ id, dot }: { readonly id: string; readonly dot?: StateDotState | undefined }) {
  const [initials, hue] = MARKS[id] ?? [id.slice(0, 2), 'slate']
  return (
    <span className={css.logo} data-hue={hue} aria-hidden="true">
      {initials}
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
